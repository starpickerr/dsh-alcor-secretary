"""Serve the library independently of calendar, reminders and the organizer write queue."""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from business.knowledge import Knowledge
from business.knowledge_finder import Watcher


def main():
    root = Path(sys.argv[1])
    root.mkdir(parents=True, exist_ok=True)
    library = Knowledge(root / "knowledge.sqlite3")
    watcher=Watcher(root/'knowledge.sqlite3',library.semantic.wake.set)
    try:
        for line in sys.stdin:
            request = json.loads(line)
            try:
                args = request["input"]
                if args["domain"] != "knowledge":
                    raise ValueError("不支持的知识库操作。")
                if request["action"] == "peer_sync":
                    from business.peer_sync import invoke
                    value = invoke(library, **args)
                elif request["action"] == "invoke":
                    context = args.get("scope",args)
                    fields = ("workspaceId","sessionId","actor","temporary","allowAutoArchive")
                    value = library.invoke(args["method"], args.get("arguments", {}), args.get("request_id"),
                                           **{k:context[k] for k in fields if k in context})
                    if args['method'] in ('finder_add','finder_retry','finder_revoke','finder_pause'):
                        watcher.wake.set()
                else:
                    raise ValueError("不支持的知识库操作。")
                reply = {"ok": True, "value": value}
            except Exception as error:
                reply = {
                    "ok": False,
                    "errorType": type(error).__name__,
                    "error": str(error) if isinstance(error, ValueError) else "知识库操作未完成，请重试。",
                }
            print(json.dumps({"id": request["id"], **reply}, ensure_ascii=False), flush=True)
    finally:
        watcher.close()
        library.close()


if __name__ == "__main__":
    from business.apple_cutover import worker_lock
    with worker_lock(sys.argv[1]):
        main()
