"""Local ACP fixture. Fails if prompted before read-only mode is active."""
import json
import sys
import time
from pathlib import Path

def write(**payload):
    print(json.dumps({"jsonrpc": "2.0", **payload}), flush=True)

safe = False
count = 0
for line in sys.stdin:
    message = json.loads(line)
    method = message.get("method")
    if "id" not in message:
        continue
    if method == "initialize":
        result = {"protocolVersion": 1, "agentCapabilities": {}, "authMethods": []}
    elif method == "session/new":
        result = {"sessionId": "fixture", "modes": {"currentModeId": "default", "availableModes": [
            {"id": "read-only", "name": "Read Only"}]}}
        if "--no-modes" in sys.argv:
            del result["modes"]
    elif method == "session/set_mode":
        safe = message["params"]["modeId"] == "read-only"
        result = {}
    elif method == "session/prompt":
        assert safe
        count += 1
        parts = [f"응답 {count}", " [정의](src/main.ts#L2)"]
        if count == 5:
            parts = ["# hello\n\n## 역할과 정의\n[hello](src/main.ts#L3)는 인사말을 반환합니다.\n\n## 호출부와 사용처\n[호출](src/main.ts#L4)에서 실행됩니다.\n\n## 내부 흐름\n인사말을 읽고 반환합니다.\n\n```mermaid\nflowchart LR\nA[호출] --> B[반환]\n```"]
        if count == 1 and "--stream" in sys.argv:
            parts += ["\n\n```mermaid\nflowchart LR\nA --> B", "\nB --> C\n```", "\n\n후속 설명"]
        for index, part in enumerate(parts):
            if index >= 3:
                gate = Path(sys.argv[sys.argv.index("--stream") + 1]) / str(index)
                deadline = time.monotonic() + 12
                while not gate.exists() and time.monotonic() < deadline:
                    time.sleep(0.025)
            write(method="session/update", params={"sessionId": "fixture", "update": {
                "sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": part}}})
        result = {"stopReason": "end_turn"}
    else:
        result = {}
    write(id=message["id"], result=result)
