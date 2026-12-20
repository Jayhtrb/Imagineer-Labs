#!/usr/bin/env python3
"""Imagineer Labs — direct Hermes Agent runner.

Runs one Hermes AIAgent turn in the current (isolated) workspace/HERMES_HOME
without needing the messaging gateway or launchd/systemd service. The caller
writes config.yaml (model/providers/agent/mcp_servers), sets the provider API
key in env and passes the task prompt path as argv[1]. Prints one JSON object
on stdout as the final line.
"""
from __future__ import annotations

import json
import logging
import os
import sys
import time
import traceback


def main() -> int:
    task_path = sys.argv[1] if len(sys.argv) > 1 else ""
    task = open(task_path, encoding="utf-8").read() if task_path else sys.stdin.read()
    toolsets_raw = os.environ.get("IMAGINEER_HERMES_TOOLSETS_JSON", "")
    toolsets = json.loads(toolsets_raw) if toolsets_raw else None
    mcp_toolsets_raw = os.environ.get("IMAGINEER_HERMES_MCP_TOOLSETS_JSON", "")
    if mcp_toolsets_raw:
        mcp_toolsets = json.loads(mcp_toolsets_raw) or []
        if toolsets is None:
            toolsets = list(mcp_toolsets)
        else:
            toolsets = list(dict.fromkeys([*toolsets, *mcp_toolsets]))
    max_turns = int(os.environ.get("IMAGINEER_HERMES_MAX_TURNS") or "12")
    model = os.environ.get("IMAGINEER_HERMES_MODEL") or None
    session_id = os.environ.get("IMAGINEER_HERMES_SESSION_ID") or None
    tool_events: list[dict] = []

    def on_tool(event_type: str, tool_name: str | None = None, preview=None, args=None, **kwargs):
        if event_type in ("tool.started", "tool.completed"):
            item = {
                "event": event_type,
                "name": tool_name or "unknown",
                "is_error": bool(kwargs.get("is_error", False)),
            }
            if event_type == "tool.started" and isinstance(args, dict):
                item["input"] = {k: v for k, v in list(args.items())[:8]}
            if event_type == "tool.completed":
                result = kwargs.get("result")
                if result is not None:
                    item["output"] = str(result)[:2000]
                duration = kwargs.get("duration")
                if duration is not None:
                    item["duration_ms"] = int(float(duration) * 1000)
            tool_events.append(item)

    started = time.time()
    try:
        if mcp_toolsets_raw:
            try:
                from hermes_cli.mcp_startup import ensure_mcp_discovery_before_agent_build
                # NB: the startup filter expects bare MCP server names, not mcp-<name>
                # toolset names; leave the filter unset so configured servers are allowed.
                ensure_mcp_discovery_before_agent_build(
                    logger=logging.getLogger("imagineer.hermes"),
                    timeout=8.0,
                    single_query=True,
                )
            except Exception:
                # MCP discovery is best-effort; a slow/broken server must not kill the task.
                pass
        from run_agent import AIAgent

        kwargs = {
            "model": model or "",
            "max_iterations": max_turns,
            "enabled_toolsets": toolsets,
            "skip_context_files": True,
            "load_soul_identity": False,
            "skip_memory": False,
            "skip_background_review": True,
            "quiet_mode": True,
            "cwd": os.getcwd(),
            "tool_progress_callback": on_tool,
        }
        if session_id:
            kwargs["session_id"] = session_id
        agent = AIAgent(**kwargs)
        res = agent.run_conversation(user_message=task)
        if not isinstance(res, dict):
            res = {"final_response": str(res)}
        out = {
            "ok": not bool(res.get("failed") or res.get("error") or res.get("error_detail")),
            "final_response": res.get("final_response") or "",
            "api_calls": res.get("api_calls"),
            "session_id": res.get("session_id") or getattr(agent, "session_id", None),
            "input_tokens": res.get("input_tokens") or getattr(agent, "session_input_tokens", 0) or 0,
            "output_tokens": res.get("output_tokens") or getattr(agent, "session_output_tokens", 0) or 0,
            "error": res.get("error") or res.get("error_detail"),
            "tool_events": tool_events[:120],
            "duration_ms": int((time.time() - started) * 1000),
            "model": getattr(agent, "model", None) or model,
            "provider": getattr(agent, "provider", None) or "",
            "base_url": getattr(agent, "base_url", None) or "",
        }
    except Exception as exc:  # noqa: BLE001 - report a structured failure to the adapter
        out = {
            "ok": False,
            "final_response": "",
            "error": f"{type(exc).__name__}: {exc}"[:1000],
            "traceback": traceback.format_exc()[-3000:],
            "tool_events": tool_events[:120],
            "duration_ms": int((time.time() - started) * 1000),
            "model": model,
        }
    print(json.dumps(out, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
