"""Bills plugin entry — no Stella agent.bills imports."""

from __future__ import annotations

import sys
import base64
import json
import inspect
from pathlib import Path
from typing import Any, TYPE_CHECKING

if TYPE_CHECKING:
    from business.bills.domain.service import BillsService

OPERATION_OVERRIDES = {'delete_ledger': 'delete', 'delete_budget': 'delete', 'delete_account': 'delete', 'delete_recurring': 'delete'}

SERVICE_DESCRIPTORS = [
    {
        "contract": "stella.bills@1",
        "methods": [
            {
                "name": name,
                "inputSchema": {"type": "object"},
                "outputSchema": {"type": "object"},
                "effect": effect,
                "operation": OPERATION_OVERRIDES.get(name, "read" if effect == "query" else "write"),
                "permissions": [perm],
                "resourceScope": ["user"],
                "idempotency": idem,
                "timeoutMs": 30000,
            }
            for name, effect, perm, idem in (
                ("list_ledger", "query", "bills.read", False),
                ("import_files", "domainWrite", "bills.write", True),
                ("list_ledger_between", "query", "bills.read", False),
                ("ledger_report", "query", "bills.read", False),
                ("statement_reports", "query", "bills.read", False),
                ("get_ledger", "query", "bills.read", False),
                ("create_ledger", "domainWrite", "bills.write", True),
                ("update_ledger", "domainWrite", "bills.write", True),
                ("delete_ledger", "domainWrite", "bills.write", True),
                ("list_statements", "query", "bills.read", False),
                ("get_statement", "query", "bills.read", False),
                ("export_ledger", "query", "bills.read", False),
                ("export_ledger_csv", "query", "bills.read", False),
                ("get_operation", "query", "bills.read", False),
            )
        ],
    }
]


# Shared with the Agent's security classifier. Never dispatch arbitrary
# service attributes: this table is the public boundary, including **kwargs.
API = json.loads(Path(__file__).with_name('finance-api.json').read_text())
FIELDS = {method:fields.split() for group in API.values() for method,fields in group.items()}
LINKS = {*API['link'], 'set_finance_briefing'}
for name,fields in FIELDS.items():
    read = name in API['read'] or name=='finance_links'
    schema = dict(type='object',properties={k.rstrip('!'):{} for k in fields},
                  required=[k[:-1] for k in fields if k.endswith('!')],additionalProperties=False)
    SERVICE_DESCRIPTORS[0]['methods'].append(dict(name=name,inputSchema=schema,outputSchema={'type':'object'},
        effect='query' if read else 'domainWrite',operation='read' if read else 'write',
        permissions=['bills.read' if read else 'bills.write'],resourceScope=['user'],
        idempotency=not read,timeoutMs=30000))


def validate(method, params):
    fields = FIELDS[method]
    if set(params)-{k.rstrip('!') for k in fields} or any(k.endswith('!') and k[:-1] not in params for k in fields):
        raise ValueError('账单参数缺失或不支持，请查看对应方法的 catalog。')
    for key,value in params.items():
        if key in ('expectedRevision','expected_revision') and (type(value) is not int or value<1):
            raise ValueError('请先读取当前版本。')
        if key in ('patch','payload','match') and not isinstance(value,dict):
            raise ValueError('账单参数应为对象。')
        if key in ('offset','limit') and (type(value) is not int or value<0 or key=='limit' and not 1<=value<=500):
            raise ValueError('分页范围无效。')


def finance_call(svc,method,params,idem):
    validate(method,params)
    if method in ('finance_compare','finance_amount'):
        from .analysis import compare, amount
        return _ok(compare(svc,**params) if method=='finance_compare' else amount(**params))
    fn = getattr(svc,method)
    if method in API['read']:
        return _ok(fn(**params))
    if 'idempotency_key' in inspect.signature(fn,follow_wrapped=False).parameters or 'idempotency_key' in inspect.signature(fn).parameters:
        params['idempotency_key'] = idem
    return _write_ok(fn(**params),idem)


def _service(invoke_params: dict[str, Any]) -> BillsService:
    from business.bills.domain.service import BillsService
    from business.bills.domain.store import BillStore

    if '_billService' in invoke_params:
        return invoke_params['_billService']
    handle = invoke_params.get("_hostDataHandle") or {}
    db_path = handle.get("dbPath")
    if not db_path:
        raise RuntimeError("host data handle with dbPath required")
    return BillsService(BillStore(Path(db_path)))


def handle_invoke(invoke_params: dict[str, Any], *, on_error=None) -> dict[str, Any]:
    method = invoke_params["method"]
    params = dict(invoke_params.get("input") or {})
    idem = invoke_params.get("idempotencyKey")
    try:
        svc = _service(invoke_params)
        if method in FIELDS and method not in LINKS:
            return finance_call(svc,method,params,idem)
        if method == "import_files":
            if set(params)-{'files','dry_run','partial'}:
                raise ValueError('导入参数无效。')
            options = {k:params[k] for k in ('dry_run','partial') if k in params}
            if idem:
                options['idempotency_key'] = idem
            return _write_ok(svc.import_files(params['files'],**options),idem or 'bill-import')
        if method == "list_ledger":
            return _ok(svc.list_ledger(int(params["year"]), int(params["month"])))
        if method == "list_ledger_between":
            return _ok(svc.list_ledger_between(params["start"], params["end"]))
        if method == "ledger_report":
            from .domain.reports import ledger_report
            return _ok(ledger_report(svc, params["start"], params["end"]))
        if method == "statement_reports":
            from .domain.reports import statement_reports
            return _ok(statement_reports(svc, params["period_type"], int(params["year"])))
        if method == "get_ledger":
            return _ok(svc.get_ledger(params["id"]))
        if method == "create_ledger":
            saved = svc.create_ledger(params, idempotency_key=idem)
            return _write_ok(saved, idem or saved["id"])
        if method == "update_ledger":
            entry_id = params["id"]
            patch = dict(params.get("patch") or params)
            expected = patch.pop("expectedRevision", params.get("expectedRevision"))
            patch.pop("id", None)
            saved = svc.update_ledger(
                entry_id,
                patch,
                expected_revision=expected,
                idempotency_key=idem,
            )
            return _write_ok(saved, idem or saved["id"])
        if method == "delete_ledger":
            svc.delete_ledger(
                params["id"],
                expected_revision=params.get("expectedRevision"),
                idempotency_key=idem,
            )
            return {
                "status": "succeeded",
                "sideEffects": "committed",
                "value": {"deleted": True, "id": params["id"]},
                "operationId": idem or params["id"],
            }
        if method == "list_statements":
            return _ok(svc.list_statements(params.get("period_type"), params.get("year")))
        if method == "get_statement":
            return _ok(svc.get_statement(params["id"]))
        if method == "get_operation":
            return _ok(svc.get_operation(params["operationId"]))
        if method == "export_ledger_csv":
            from business.bills.domain.export import build_ledger_csv
            from .analysis import export_rows
            return _ok({"content": build_ledger_csv(export_rows(svc,params))})
        if method == "export_ledger":
            from business.bills.domain.export import build_ledger_xlsx

            start, end = params["start"], params["end"]
            from .analysis import export_rows
            rows = export_rows(svc,params)
            data = build_ledger_xlsx(rows, start, end, params.get("lang", "zh"))
            return _ok({"encoding": "base64", "content": base64.b64encode(data).decode("ascii")})
        return {
            "status": "failed",
            "sideEffects": "none",
            "error": {"code": "not_found", "message": f"unknown method: {method}"},
        }
    except KeyError as exc:
        if on_error is not None:
            on_error(exc)
        return {"status": "failed", "sideEffects": "none", "error": {"code": "not_found", "message": str(exc)}}
    except ValueError as exc:
        if on_error is not None:
            on_error(exc)
        code = "conflict" if "conflict" in str(exc) else "invalid_argument"
        return {"status": "failed", "sideEffects": "none", "error": {"code": code, "message": str(exc)}}
    except Exception as exc:
        if on_error is not None:
            on_error(exc)
        return _unexpected(exc, read_only=any(row['name'] == method and row['effect'] == 'query' for row in SERVICE_DESCRIPTORS[0]['methods']))


def _ok(value: Any) -> dict[str, Any]:
    return {"status": "succeeded", "sideEffects": "none", "value": value}


def _write_ok(value: Any, operation_id: str) -> dict[str, Any]:
    return {
        "status": "succeeded",
        "sideEffects": "committed",
        "value": value,
        "operationId": operation_id,
    }


def _unexpected(error, *, read_only):
    # Unknown writes may already have committed; never invite an automatic retry.
    import sqlite3
    if isinstance(error, PermissionError):
        code, message = 'resource_permission_denied', '插件资源访问被拒绝，请核对资源授权及系统目录权限；不能据此认定需要更改 DSH 审批策略。'
    elif isinstance(error, FileNotFoundError):
        code, message = 'local_path_missing', '插件需要的本地文件或程序不存在，请检查插件安装、数据目录及配置路径。'
    elif isinstance(error, sqlite3.Error):
        code, message = 'storage_error', '插件数据库操作失败，请检查数据目录权限、磁盘空间及其他实例占用；保留数据库和备份，不要删除数据库重试。'
    elif isinstance(error, OSError):
        code, message = 'io_error', '插件读写或外部连接失败，请检查磁盘空间、系统目录权限、网络与代理。'
    else:
        code, message = 'plugin_internal_error', '插件发生未分类错误，请核对插件版本与日志；不能据此认定为账号或审批问题。'
    if not read_only:
        message += ' 本次写入结果尚未确认，请先刷新核对，勿直接重复执行。'
    return {'status': 'failed' if read_only else 'unknown', 'sideEffects': 'none' if read_only else 'unknown',
            'error': {'code': code, 'message': message}}
