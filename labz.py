#!/usr/bin/env python3
"""Labz local startup helper.

Run with:
  python labz.py

The script keeps first-run setup boring: verify Docker, create `.env`
from `.env.example` when missing, summarize missing configuration
without printing secret values, start the Docker Compose stack, wait
for the backend/frontend, then open the UI.
"""

from __future__ import annotations

import argparse
import os
import shutil
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
import webbrowser
from dataclasses import dataclass
from pathlib import Path


ROOT = Path(__file__).resolve().parent
ENV_FILE = ROOT / ".env"
ENV_EXAMPLE = ROOT / ".env.example"
DEFAULT_BACKEND_PORT = 4000
DEFAULT_FRONTEND_PORT = 5173


@dataclass(frozen=True)
class ConfigItem:
  name: str
  required: bool
  enables: str


@dataclass(frozen=True)
class StartupPorts:
  backend: int
  frontend: int

  @property
  def backend_url(self) -> str:
    return f"http://localhost:{self.backend}"

  @property
  def frontend_url(self) -> str:
    return f"http://localhost:{self.frontend}"

  @property
  def health_url(self) -> str:
    return f"{self.backend_url}/health"


def main() -> int:
  try:
    sys.stdout.reconfigure(line_buffering=True)
    sys.stderr.reconfigure(line_buffering=True)
  except AttributeError:
    pass
  parser = argparse.ArgumentParser(description="Start Labz locally.")
  parser.add_argument(
    "command",
    nargs="?",
    default="up",
    choices=["up", "check", "status", "logs", "stop", "reset"],
    help="Default: up. reset removes local Docker volumes.",
  )
  parser.add_argument("--no-open", action="store_true", help="Do not open the browser.")
  parser.add_argument("--verbose", action="store_true", help="Stream command output.")
  args = parser.parse_args()

  os.chdir(ROOT)

  if args.command == "check":
    return cmd_check()
  if args.command == "status":
    return run(["docker", "compose", "ps"], check=False)
  if args.command == "logs":
    return run(["docker", "compose", "logs", "-f", "--tail=200"], check=False)
  if args.command == "stop":
    return run(["docker", "compose", "down"], check=False)
  if args.command == "reset":
    print("Stopping Labz and removing local Docker volumes.")
    return run(["docker", "compose", "down", "-v"], check=False)
  return cmd_up(open_browser=not args.no_open, verbose=args.verbose)


def cmd_check() -> int:
  docker_ok = check_docker()
  env = ensure_env()
  report_config(env)
  if docker_ok:
    print_ok("Docker is installed and reachable.")
  return 0 if docker_ok else 1


def cmd_up(*, open_browser: bool, verbose: bool) -> int:
  if not check_docker():
    return 1
  env = ensure_env()
  report_config(env)
  ports = choose_ports()
  compose_env = os.environ.copy()
  compose_env["LABZ_HOST_BACKEND_PORT"] = str(ports.backend)
  compose_env["LABZ_HOST_FRONTEND_PORT"] = str(ports.frontend)

  print_step("Starting Docker stack")
  code = run(
    ["docker", "compose", "up", "-d", "--build"],
    check=False,
    verbose=True if not verbose else verbose,
    env=compose_env,
  )
  if code != 0:
    print_error("Docker Compose failed to start Labz.")
    print_next_steps()
    return code

  if not wait_for_http(ports.health_url, "backend", timeout_seconds=240):
    print_error("Backend did not become healthy.")
    show_logs("backend")
    print_next_steps()
    return 1
  if not wait_for_http(ports.frontend_url, "frontend", timeout_seconds=180):
    print_error("Frontend did not become reachable.")
    show_logs("frontend")
    print_next_steps()
    return 1

  print()
  print_ok("Labz is running.")
  print(f"  UI:       {ports.frontend_url}")
  print(f"  Backend:  {ports.backend_url}")
  print(f"  Health:   {ports.health_url}")
  print("  Logs:     python labz.py logs")
  print("  Stop:     python labz.py stop")

  if open_browser:
    try:
      webbrowser.open(ports.frontend_url)
    except Exception:
      print_warn(f"Could not open the browser automatically. Open {ports.frontend_url}.")
  return 0


def choose_ports() -> StartupPorts:
  existing_backend = compose_port("backend", 4000)
  existing_frontend = compose_port("frontend", 5173)
  if existing_backend and existing_frontend:
    return StartupPorts(backend=existing_backend, frontend=existing_frontend)
  backend = first_free_port(DEFAULT_BACKEND_PORT)
  frontend = first_free_port(DEFAULT_FRONTEND_PORT)
  if backend != DEFAULT_BACKEND_PORT:
    print_warn(f"Port {DEFAULT_BACKEND_PORT} is in use; using backend port {backend}.")
  if frontend != DEFAULT_FRONTEND_PORT:
    print_warn(f"Port {DEFAULT_FRONTEND_PORT} is in use; using frontend port {frontend}.")
  return StartupPorts(backend=backend, frontend=frontend)


def compose_port(service: str, private_port: int) -> int | None:
  try:
    raw = subprocess.check_output(
      ["docker", "compose", "port", service, str(private_port)],
      cwd=ROOT,
      stderr=subprocess.DEVNULL,
      text=True,
    ).strip()
  except subprocess.CalledProcessError:
    return None
  if not raw:
    return None
  try:
    return int(raw.rsplit(":", 1)[1])
  except (IndexError, ValueError):
    return None


def first_free_port(start: int) -> int:
  for port in range(start, start + 50):
    if port_available(port):
      return port
  raise SystemExit(f"No free local port found in range {start}-{start + 49}.")


def port_available(port: int) -> bool:
  with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
    sock.settimeout(0.2)
    return sock.connect_ex(("127.0.0.1", port)) != 0


def check_docker() -> bool:
  if shutil.which("docker") is None:
    print_error("Docker is not installed or is not on PATH.")
    print("Install Docker Desktop, start it, then run `python labz.py` again.")
    return False
  if run(["docker", "info"], check=False, quiet=True) != 0:
    print_error("Docker is installed but the daemon is not reachable.")
    print("Start Docker Desktop, wait until it is ready, then retry.")
    return False
  if run(["docker", "compose", "version"], check=False, quiet=True) != 0:
    print_error("`docker compose` v2 is not available.")
    print("Update Docker Desktop or install the Docker Compose plugin.")
    return False
  return True


def ensure_env() -> dict[str, str]:
  if not ENV_FILE.exists():
    if not ENV_EXAMPLE.exists():
      raise SystemExit("Missing both .env and .env.example.")
    shutil.copyfile(ENV_EXAMPLE, ENV_FILE)
    print_warn("No .env found; copied .env.example to .env.")
    print_warn("Labz will still start, but missing providers will show in the UI.")
  return parse_env(ENV_FILE)


def parse_env(path: Path) -> dict[str, str]:
  out: dict[str, str] = {}
  for raw in path.read_text(encoding="utf-8").splitlines():
    line = raw.strip()
    if not line or line.startswith("#") or "=" not in line:
      continue
    key, value = line.split("=", 1)
    key = key.strip()
    value = value.strip().strip('"').strip("'")
    out[key] = value
  return out


def report_config(env: dict[str, str]) -> None:
  prompt_provider = provider(env, "PROMPT_PROVIDER", "LABZ_PROMPT_PROVIDER", default="openai")
  tts_provider = provider(env, "TTS_PROVIDER", "LABZ_TTS_PROVIDER", default="auto")
  auth_provider = provider(env, "AUTH_PROVIDER", "LABZ_AUTH_PROVIDER", default="google")
  voice_provider = provider(env, "VOICE_PROVIDER", "LABZ_VOICE_PROVIDER", default="server")

  items = [
    ConfigItem(
      "OPENAI_API_KEY",
      required=prompt_provider == "openai",
      enables="chat, memory extraction, embeddings, and OpenAI TTS",
    ),
    ConfigItem(
      "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET",
      required=False,
      enables="Gmail, Calendar, Drive, Docs, and Contacts",
    ),
    ConfigItem(
      "ELEVENLABS_API_KEY",
      required=tts_provider == "elevenlabs",
      enables="ElevenLabs voice playback",
    ),
    ConfigItem(
      "AUTH_GOOGLE_CLIENT_ID / AUTH_GOOGLE_CLIENT_SECRET / AUTH_SESSION_SECRET",
      required=auth_provider == "google" and env.get("NODE_ENV") == "production",
      enables="Google login and session cookies",
    ),
    ConfigItem(
      "EMAIL / PASSWORD",
      required=False,
      enables="legacy provider login experiments only; many services require OAuth or app passwords",
    ),
  ]

  missing_required: list[ConfigItem] = []
  missing_optional: list[ConfigItem] = []
  for item in items:
    if item_missing(item.name, env):
      (missing_required if item.required else missing_optional).append(item)

  print_step("Configuration")
  print(f"  PROMPT_PROVIDER={prompt_provider}")
  print(f"  VOICE_PROVIDER={voice_provider}")
  print(f"  TTS_PROVIDER={tts_provider}")
  print(f"  AUTH_PROVIDER={auth_provider}")
  if missing_required:
    print_warn("  Required values missing:")
    for item in missing_required:
      print(f"    - {item.name}: {item.enables}")
  else:
    print_ok("  Required values present for the selected providers.")
  if missing_optional:
    print("  Optional values missing:")
    for item in missing_optional:
      print(f"    - {item.name}: {item.enables}")
  print("  Secret values are never printed here or in the setup UI.")


def provider(env: dict[str, str], primary: str, legacy: str, *, default: str) -> str:
  return (env.get(primary) or env.get(legacy) or default).strip().lower()


def item_missing(name: str, env: dict[str, str]) -> bool:
  parts = [p.strip() for p in name.split("/") if p.strip()]
  return any(not env.get(part) for part in parts)


def wait_for_http(url: str, label: str, *, timeout_seconds: int) -> bool:
  print_step(f"Waiting for {label}")
  deadline = time.monotonic() + timeout_seconds
  while time.monotonic() < deadline:
    try:
      with urllib.request.urlopen(url, timeout=2) as response:
        if 200 <= response.status < 500:
          print_ok(f"  {label} ready: {url}")
          return True
    except (urllib.error.URLError, TimeoutError, ConnectionError, OSError):
      pass
    time.sleep(2)
  return False


def show_logs(service: str) -> None:
  print(f"Last 100 {service} log lines:")
  run(["docker", "compose", "logs", "--tail=100", service], check=False)


def print_next_steps() -> None:
  print("Next steps:")
  print("  1. Run `python labz.py check` to verify Docker and .env.")
  print("  2. Run `python labz.py logs` for live container logs.")
  print("  3. Confirm Docker Desktop has enough CPU/RAM and ports 4000/5173 are free.")


def run(
  cmd: list[str],
  *,
  check: bool,
  quiet: bool = False,
  verbose: bool = True,
  env: dict[str, str] | None = None,
) -> int:
  stdout = subprocess.DEVNULL if quiet or not verbose else None
  stderr = subprocess.DEVNULL if quiet or not verbose else None
  proc = subprocess.run(cmd, cwd=ROOT, stdout=stdout, stderr=stderr, env=env)
  if check and proc.returncode != 0:
    raise subprocess.CalledProcessError(proc.returncode, cmd)
  return proc.returncode


def print_step(message: str) -> None:
  print(f"\n==> {message}")


def print_ok(message: str) -> None:
  print(f"OK: {message}")


def print_warn(message: str) -> None:
  print(f"Warning: {message}")


def print_error(message: str) -> None:
  print(f"Error: {message}", file=sys.stderr)


if __name__ == "__main__":
  raise SystemExit(main())
