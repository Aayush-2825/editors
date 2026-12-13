"""Real-browser acceptance for two authenticated users on the normal pnpm dev stack.

Usage:
  REALTIME_E2E_TAG=e2e-chat-... python apps/web/e2e/realtime-chat-acceptance.py

Set REALTIME_E2E_KEEP_FIXTURES=1 to retain the local fixture for debugging.
Artifacts (screenshots and console log) are written to e2e/artifacts/.
"""

from __future__ import annotations

import json
import os
import subprocess
import time
from pathlib import Path

from playwright.sync_api import Browser, BrowserContext, Page, expect, sync_playwright

ROOT = Path(__file__).resolve().parents[3]
ARTIFACTS = Path(__file__).resolve().parent / "artifacts"
API_DIR = ROOT / "apps" / "api"
TAG = os.environ.get("REALTIME_E2E_TAG", "")
if not TAG.startswith("e2e-chat-"):
    raise SystemExit("Set REALTIME_E2E_TAG=e2e-chat-<fixture-tag> first.")


def load_fixture() -> dict:
    result = subprocess.run(
        ["node", "--env-file-if-exists=../../.env", "scripts/realtime-browser-fixtures.mjs"],
        cwd=API_DIR,
        env={**os.environ, "REALTIME_E2E_TAG": TAG},
        text=True,
        capture_output=True,
    )
    if result.returncode:
        raise RuntimeError(f"Fixture setup failed:\n{result.stdout}\n{result.stderr}")
    return json.loads(result.stdout.strip().splitlines()[-1])


def cleanup_fixture() -> None:
    if os.environ.get("REALTIME_E2E_KEEP_FIXTURES") == "1":
        return
    subprocess.run(
        ["node", "--env-file-if-exists=../../.env", "scripts/realtime-browser-fixtures.mjs", "cleanup"],
        cwd=API_DIR,
        env={**os.environ, "REALTIME_E2E_TAG": TAG},
        check=True,
        text=True,
    )


def attach_console_log(page: Page, filename: str, browser_errors: list[str]) -> None:
    target = ARTIFACTS / filename
    target.parent.mkdir(parents=True, exist_ok=True)
    stream = target.open("w", encoding="utf-8")

    def on_console(message) -> None:
        line = f"console.{message.type}: {message.text}"
        stream.write(line + "\n")
        stream.flush()
        if message.type == "error":
            browser_errors.append(line)

    def on_page_error(error) -> None:
        line = f"pageerror: {error}"
        stream.write(line + "\n")
        stream.flush()
        browser_errors.append(line)

    page.on("console", on_console)
    page.on("pageerror", on_page_error)
    page.on("requestfailed", lambda request: stream.write(f"requestfailed: {request.method} {request.url} {request.failure}\n"))


def sign_in(page: Page, slug: str, account: dict, password: str) -> None:
    page.goto(f"http://{slug}.localhost:3000/sign-in", wait_until="domcontentloaded")
    email = page.locator('input[type="email"]:visible').first
    password_input = page.locator('input[type="password"]:visible').first
    submit = page.get_by_role("button", name="Sign in", exact=True)
    expect(email).to_be_visible()
    email.fill(account["email"])
    password_input.fill(password)
    expect(password_input).to_have_value(password, timeout=10_000)
    expect(submit).to_be_enabled(timeout=10_000)
    submit.click()
    page.wait_for_url(f"http://{slug}.localhost:3000/**", timeout=20_000)
    page.wait_for_load_state("networkidle", timeout=30_000)


def wait_for_connected(page: Page) -> None:
    expect(page.get_by_text("Live", exact=True).first).to_be_visible(timeout=20_000)


def main() -> None:
    ARTIFACTS.mkdir(parents=True, exist_ok=True)
    fixture = load_fixture()
    browser_errors: list[str] = []
    realtime_log = Path(os.environ.get("REALTIME_LOG", str(ROOT / "dev-stack.log")))
    realtime_log_before = realtime_log.read_text(encoding="utf-8", errors="replace") if realtime_log.exists() else ""
    client = None
    contexts: list[BrowserContext] = []
    passed: list[str] = []

    try:
        with sync_playwright() as playwright:
            browser: Browser = playwright.chromium.launch(headless=True)
            context_a = browser.new_context(viewport={"width": 1440, "height": 1000})
            context_b = browser.new_context(viewport={"width": 1440, "height": 1000})
            context_client = browser.new_context(viewport={"width": 1280, "height": 900})
            contexts.extend([context_a, context_b, context_client])
            page_a = context_a.new_page()
            page_b = context_b.new_page()
            page_client = context_client.new_page()
            attach_console_log(page_a, "owner-console.log", browser_errors)
            attach_console_log(page_b, "editor-console.log", browser_errors)
            attach_console_log(page_client, "client-console.log", browser_errors)

            sign_in(page_a, fixture["workspaceSlug"], fixture["accounts"][0], fixture["password"])
            sign_in(page_b, fixture["workspaceSlug"], fixture["accounts"][1], fixture["password"])
            page_a.goto(f"http://{fixture['workspaceSlug']}.localhost:3000/chat", wait_until="networkidle")
            page_b.goto(f"http://{fixture['workspaceSlug']}.localhost:3000/chat", wait_until="networkidle")
            wait_for_connected(page_a)
            wait_for_connected(page_b)
            expect(page_a.get_by_role("heading", name="general")).to_be_visible()
            expect(page_b.get_by_role("heading", name="general")).to_be_visible()
            passed.append("Both authenticated internal users open the same tenant channel and show Live.")

            composer_a = page_a.get_by_placeholder("Write a message… (use @ to mention teammates)")
            composer_b = page_b.get_by_placeholder("Write a message… (use @ to mention teammates)")
            marker = f"browser-live-{int(time.time())}"
            composer_a.fill(marker)
            expect(page_b.get_by_text("Realtime Owner is typing…", exact=True)).to_be_visible(timeout=10_000)
            page_a.get_by_role("button", name="Send", exact=False).click()
            expect(page_b.get_by_text(marker, exact=True)).to_be_visible(timeout=10_000)
            passed.append("A's typing indicator and message appear for B without refresh.")

            reaction_button = page_b.get_by_role("button", name="Add reaction").last
            reaction_button.click()
            page_b.get_by_role("button", name="🔥", exact=True).last.click()
            expect(page_a.get_by_text("🔥", exact=True)).to_be_visible(timeout=10_000)
            passed.append("B's reaction is delivered to A.")

            edit_button = page_a.get_by_role("button", name="Edit message").last
            edit_button.click()
            page_a.locator("input").filter(has=page_a.locator("[value]")).last.fill(marker + " edited")
            page_a.get_by_role("button").filter(has=page_a.locator("svg")).last.click()
            expect(page_b.get_by_text(marker + " edited", exact=True)).to_be_visible(timeout=10_000)
            passed.append("A's edit is delivered to B.")

            page_a.get_by_role("button", name="Quick chat drawer").click()
            expect(page_a.get_by_role("complementary", name="Quick Studio Chat")).to_be_visible()
            drawer = page_a.get_by_role("complementary", name="Quick Studio Chat")
            expect(drawer.get_by_text(marker + " edited", exact=True)).to_be_visible(timeout=10_000)
            shared_marker = marker + " shared-provider"
            composer_b.fill(shared_marker)
            page_b.get_by_role("button", name="Send", exact=False).click()
            expect(page_a.get_by_text(shared_marker, exact=True)).to_be_visible(timeout=10_000)
            expect(drawer.get_by_text(shared_marker, exact=True)).to_be_visible(timeout=10_000)
            expect(page_a.get_by_role("heading", name="general")).to_be_visible()
            passed.append("One user sees the same message in full chat and quick-chat drawer (provider scoped at app level).")

            page_client.goto(f"http://{fixture['workspaceSlug']}.localhost:3000/sign-in", wait_until="domcontentloaded")
            page_client.locator('input[type="email"]:visible').first.fill(fixture["accounts"][2]["email"])
            client_password = page_client.locator('input[type="password"]:visible').first
            client_password.fill(fixture["password"])
            expect(client_password).to_have_value(fixture["password"])
            client_submit = page_client.get_by_role("button", name="Sign in", exact=True)
            expect(client_submit).to_be_enabled(timeout=10_000)
            client_submit.click()
            page_client.wait_for_load_state("networkidle", timeout=30_000)
            response = page_client.goto(f"http://{fixture['workspaceSlug']}.localhost:3000/chat", wait_until="domcontentloaded")
            expect(page_client).to_have_url(lambda url: "/sign-in" in url or "/portal" in url, timeout=15_000)
            expect(page_client.get_by_role("link", name="Chat", exact=True)).to_have_count(0)
            expect(page_client.get_by_role("button", name="Quick chat drawer")).to_have_count(0)
            passed.append("Client reviewer cannot open internal chat and sees neither chat nav nor quick-chat control.")

            # Use the normal realtime service process started by pnpm dev.
            pid_result = subprocess.run(
                ["powershell.exe", "-NoProfile", "-Command", "$c=Get-NetTCPConnection -State Listen -LocalPort 4001 | Select-Object -First 1; if($c){$c.OwningProcess}"],
                text=True,
                capture_output=True,
                check=True,
            )
            realtime_pid = int(pid_result.stdout.strip().splitlines()[-1])
            subprocess.run(["powershell.exe", "-NoProfile", "-Command", f"Stop-Process -Id {realtime_pid} -Force"], check=True)
            expect(page_a.get_by_text("Offline", exact=True).first).to_be_visible(timeout=12_000)
            expect(page_b.get_by_text("Offline", exact=True).first).to_be_visible(timeout=12_000)
            passed.append("Both chat pages show Offline after killing the pnpm dev realtime process.")

            subprocess.run(
                ["powershell.exe", "-NoProfile", "-Command", "$p=Start-Process -FilePath 'cmd.exe' -ArgumentList '/c pnpm --filter @repo/realtime dev' -WorkingDirectory $args[0] -PassThru; $p.Id", str(ROOT)],
                text=True,
                capture_output=True,
                check=True,
            )
            deadline = time.time() + 40
            while time.time() < deadline:
                health = subprocess.run(["curl", "-fsS", "http://127.0.0.1:4001/health"], capture_output=True)
                if health.returncode == 0:
                    break
                time.sleep(0.5)
            else:
                raise AssertionError("Realtime did not restart on port 4001 within 40 seconds.")
            wait_for_connected(page_a)
            wait_for_connected(page_b)
            missed_marker = marker + " sent-during-offline"
            composer_a = page_a.get_by_placeholder("Write a message… (use @ to mention teammates)")
            composer_a.fill(missed_marker)
            page_a.get_by_role("button", name="Send", exact=False).click()
            expect(page_b.get_by_text(missed_marker, exact=True)).to_be_visible(timeout=15_000)
            expect(page_b.get_by_text(missed_marker, exact=True)).to_have_count(1)
            passed.append("After realtime restart both pages reconnect; missed message appears exactly once.")
            page_a.screenshot(path=str(ARTIFACTS / "owner-chat-accepted.png"), full_page=True)
            page_b.screenshot(path=str(ARTIFACTS / "editor-chat-accepted.png"), full_page=True)
            page_client.screenshot(path=str(ARTIFACTS / "client-chat-denied.png"), full_page=True)
            browser.close()

        realtime_log_after = realtime_log.read_text(encoding="utf-8", errors="replace") if realtime_log.exists() else ""
        (ARTIFACTS / "realtime-log-delta.txt").write_text(realtime_log_after[len(realtime_log_before):], encoding="utf-8")
        if browser_errors:
            print("Browser console errors:")
            print("\n".join(browser_errors))
            raise AssertionError("Browser console emitted errors during acceptance.")
        print(json.dumps({"passed": passed, "artifacts": str(ARTIFACTS)}, indent=2))
    finally:
        for context in contexts:
            try:
                context.close()
            except Exception:
                pass
        cleanup_fixture()


if __name__ == "__main__":
    main()
