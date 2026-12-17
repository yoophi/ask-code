"""Local ACP fixture. Fails if prompted before read-only mode is active."""
import json
import sys
import time
from pathlib import Path

def write(**payload):
    print(json.dumps({"jsonrpc": "2.0", **payload}), flush=True)

safe = False
model = "default"
loaded = False
count = 0
for line in sys.stdin:
    message = json.loads(line)
    method = message.get("method")
    if "id" not in message:
        continue
    if method == "initialize":
        result = {"protocolVersion": 1, "agentCapabilities": {}, "authMethods": []}
        if "--models" in sys.argv:
            result["agentCapabilities"]["loadSession"] = True
    elif method in ("session/new", "session/load"):
        result = {"sessionId": "fixture", "modes": {"currentModeId": "default", "availableModes": [
            {"id": "read-only", "name": "Read Only"}]}}
        if "--models" in sys.argv:
            result["configOptions"] = [{"id": "model", "type": "select", "currentValue": model,
                "options": [{"value": name, "name": name} for name in ["alpha", "beta", "custom-id"]]}]
        if method == "session/load":
            assert message["params"]["sessionId"] == "fixture"
            loaded = True
            for role in ["user", "agent"]:
                write(method="session/update", params={"sessionId": "fixture", "update": {
                    "sessionUpdate": role + "_message_chunk", "content": {"type": "text", "text": "과거 기록"}}})
        if "--no-modes" in sys.argv:
            del result["modes"]
    elif method == "session/set_mode":
        safe = message["params"]["modeId"] == "read-only"
        result = {}
    elif method == "session/set_config_option":
        assert safe and message["params"]["configId"] == "model"
        model = message["params"]["value"]
        result = {}
    elif method == "session/prompt":
        assert safe
        count += 1
        parts = [f"응답 {count}", " [정의](src/main.ts#L2)"]
        if count == 5:
            parts = ["# hello\n\n## 역할과 정의\n[hello](src/main.ts#L3)는 인사말을 반환합니다.\n\n## 호출부와 사용처\n[호출](src/main.ts#L4)에서 실행됩니다.\n\n## 내부 흐름\n인사말을 읽고 반환합니다.\n\n```mermaid\nflowchart LR\nA[호출] --> B[반환]\n```"]
        refresh = "위키를 갱신" in str(message["params"]["prompt"])
        if refresh and count == 1:
            parts = ["# hello\n\n", "## 역할과 정의\n", "[hello](src/main.ts#L4)는 대문자 인사말을 반환합니다.", "\n\n## 호출부와 사용처\n[호출](src/main.ts#L5)\n\n## 내부 흐름\n대문자로 변환합니다.\n\n```mermaid\nflowchart LR\nA[호출] --> B[대문자]\n```"]
        if refresh and count == 2:
            parts = ["대상 함수를 확인할 수 없습니다."]
        if not refresh and count == 1 and "--stream" in sys.argv:
            parts += ["\n\n```mermaid\nflowchart LR\nA --> B", "\nB --> C\n```", "\n\n후속 설명"]
        if "--models" in sys.argv:
            parts = [f"모델 {model} / {count} / {'재개' if loaded else '신규'}"]
        for index, part in enumerate(parts):
            if index >= 3:
                gate = Path(sys.argv[sys.argv.index("--stream") + 1]) / ("refresh" if refresh else str(index))
                deadline = time.monotonic() + 12
                while not gate.exists() and time.monotonic() < deadline:
                    time.sleep(0.025)
            write(method="session/update", params={"sessionId": "fixture", "update": {
                "sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": part}}})
        result = {"stopReason": "end_turn"}
    else:
        result = {}
    write(id=message["id"], result=result)
