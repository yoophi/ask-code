"""Run against a built application, with the repository as cwd. Opens the sample guide."""
import json
import subprocess
import sys
from pathlib import Path

cli = sys.argv[1]
guide = json.loads(Path("examples/tour.json").read_text())
with subprocess.Popen([cli, "mcp", "--repo", "."], text=True, stdin=subprocess.PIPE,
                      stdout=subprocess.PIPE) as server:
    def send(method, params, number=None):
        request = {"jsonrpc": "2.0", "method": method, "params": params}
        if number is not None:
            request["id"] = number
        print(json.dumps(request), file=server.stdin, flush=True)
        if number is not None:
            response = json.loads(server.stdout.readline())
            assert response["id"] == number and "result" in response, response
            return response["result"]

    info = send("initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                               "clientInfo": {"name": "ask-code-smoke", "version": "1"}}, 1)
    print(info["serverInfo"])
    send("notifications/initialized", {})
    tools = send("tools/list", {}, 2)["tools"]
    assert [t["name"] for t in tools] == ["present_explanation"]
    bad = {"title":"bad","steps":[{"title":"outside","body":"bad","file":"../out"}]}
    for i, args in enumerate((bad, guide)):
        result = send("tools/call", {"name": "present_explanation", "arguments": args}, i + 3)
        print(result["content"][0]["text"])
        assert bool(result.get("isError")) == (i == 0)
    server.stdin.close()
    assert server.wait(timeout=5) == 0
