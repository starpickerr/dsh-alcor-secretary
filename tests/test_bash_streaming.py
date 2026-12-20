import os
import shutil
import subprocess
import sys
import threading
import time

import pytest

from agent.tools.bash.bash import Bash


posix_only = pytest.mark.skipif(Bash._IS_WIN, reason="POSIX shell command")


@pytest.mark.skipif(sys.platform != 'linux', reason='Linux mount namespace')
def test_linux_sandbox_preserves_system_directory_aliases(tmp_path):
    from agent.permission import process_sandbox
    from agent.permission.security_policy import default_policy

    env = os.environ.copy()
    plan = process_sandbox.prepare('printf aliases', str(tmp_path), [str(tmp_path)], default_policy(), env)
    try:
        for path in ('/bin', '/sbin', '/lib', '/lib64'):
            if os.path.islink(path):
                assert ['--symlink', os.readlink(path), path] in [plan.argv[i:i + 3] for i in range(len(plan.argv))]
        result = subprocess.run(plan.argv, shell=plan.shell, cwd=tmp_path, env=env,
                                capture_output=True, text=True, timeout=10)
        assert result.returncode == 0, result.stderr
        assert result.stdout == 'aliases'
    finally:
        shutil.rmtree(plan.temp_dir)


@posix_only
def test_fast_command_returns_output_without_progress(tmp_path):
    tool = Bash({"cwd": str(tmp_path)})
    progress = []
    tool.progress_callback = progress.append

    result = tool.execute({"command": "printf fast"})

    assert result.status == "success"
    assert result.result["output"] == "fast"
    assert progress == []


@posix_only
def test_timeout_returns_promptly(tmp_path):
    tool = Bash({"cwd": str(tmp_path)})
    started = time.monotonic()

    result = tool.execute({"command": "sleep 10", "timeout": 1})

    assert result.status == "error"
    assert "timed out after 1 seconds" in result.result
    assert time.monotonic() - started < 3


@posix_only
def test_cancel_stops_a_running_command(tmp_path):
    """A user cancel must not wait out the remaining timeout."""
    tool = Bash({"cwd": str(tmp_path)})
    tool.cancel_event = threading.Event()
    threading.Timer(0.5, tool.cancel_event.set).start()
    started = time.monotonic()

    result = tool.execute({"command": "sleep 30", "timeout": 60})

    assert result.status == "error"
    assert "cancelled" in result.result
    assert time.monotonic() - started < 5


@posix_only
def test_background_process_holding_pipe_does_not_hang(tmp_path):
    tool = Bash({"cwd": str(tmp_path)})
    started = time.monotonic()

    result = tool.execute({"command": "sleep 10 & printf done", "timeout": 3})

    assert result.status == "success"
    assert result.result["output"] == "done"
    assert time.monotonic() - started < 7


@posix_only
def test_output_without_trailing_newline_streams_progress(tmp_path):
    tool = Bash({"cwd": str(tmp_path)})
    progress = []
    tool.progress_callback = progress.append

    result = tool.execute({
        "command": "for i in 1 2 3 4 5; do printf .; sleep 0.3; done",
        "timeout": 5,
    })

    assert result.status == "success"
    assert result.result["output"] == "....."
    assert progress
    assert progress[-1].endswith(".")
