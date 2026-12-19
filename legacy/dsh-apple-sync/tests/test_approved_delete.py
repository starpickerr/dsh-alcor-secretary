import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'python'))
from apple_sync.approved_delete import prepare


class DeletePreflightTests(unittest.TestCase):
    def test_reports_the_actual_blocker_without_accessing_items(self):
        cases = [
            ('tasks', 'reminder_status', {'authorization': 'not_determined', 'delete_write_version': 1}, 'Apple 提醒事项未获完整访问权限'),
            ('calendar', 'status', {'authorization': 'denied', 'delete_write_version': 1}, 'Apple 日历未获完整访问权限'),
            ('tasks', 'reminder_status', {'authorization': 'full_access'}, '不支持条件删除回执'),
            ('tasks', 'reminder_status', {'authorization': 'helper_missing'}, '组件未安装'),
            ('calendar', 'status', {'authorization': 'unsupported'}, '只支持在 macOS'),
        ]
        for domain, op, capability, message in cases:
            with self.subTest(domain=domain, capability=capability):
                bridge = Mock()
                bridge.call.return_value = capability
                with self.assertRaisesRegex(PermissionError, message):
                    prepare(SimpleNamespace(bridge=bridge), domain, 'a' * 64, {})
                bridge.call.assert_called_once_with(op)
