"""Unit tests for profiles/agy-profiles (Linux mode: no keychain, no launchctl). Run: python3 -m unittest discover -s tests"""
import importlib.machinery
import importlib.util
import json
import os
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "profiles" / "agy-profiles"


def load(real, system="Linux"):
    os.environ["AGY_MULTI_REAL_HOME"] = str(real)
    os.environ["AGY_MULTI_SYSTEM"] = system
    loader = importlib.machinery.SourceFileLoader("agy_profiles_%d" % id(real), str(SCRIPT))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod


class Base(unittest.TestCase):
    def setUp(self):
        self.real = Path(tempfile.mkdtemp())
        for d in [".gemini/antigravity-cli/conversations", ".gemini/config", ".ssh", ".local/share/keyrings",
                  ".local/share/fonts", ".local/bin", "Library/Keychains", "Library/Preferences", "code"]:
            (self.real / d).mkdir(parents=True)
        (self.real / ".gitconfig").write_text("[user]\n")
        (self.real / ".gemini/antigravity-cli/settings.json").write_text(json.dumps({"model": "a"}))

    def tearDown(self):
        os.environ.pop("AGY_MULTI_REAL_HOME", None)
        os.environ.pop("AGY_MULTI_SYSTEM", None)


class LinuxHome(Base):
    def test_add_builds_shadow_home_and_launcher(self):
        m = load(self.real)
        m.cmd_add(["2"])
        h = self.real / ".agy-homes/2"
        self.assertTrue((h / ".ssh").is_symlink())
        self.assertTrue((h / ".gitconfig").is_symlink())
        self.assertTrue((h / "code").is_symlink())
        # .local is a real dir so that the keyring dir can be the profile's own
        self.assertFalse((h / ".local").is_symlink())
        self.assertFalse((h / ".local/share").is_symlink())
        self.assertTrue((h / ".local/share/fonts").is_symlink())
        self.assertTrue((h / ".local/bin").is_symlink())
        kr = h / ".local/share/keyrings"
        self.assertTrue(kr.is_dir() and not kr.is_symlink())
        self.assertEqual(oct(kr.stat().st_mode & 0o777), "0o700")
        # conversations shared, .gemini itself per profile
        self.assertFalse((h / ".gemini").is_symlink())
        self.assertTrue((h / ".gemini/antigravity-cli/conversations").is_symlink())
        self.assertTrue((h / ".gemini/config").is_symlink())
        # keyring password, private
        pw = self.real / ".local/state/agy-multi/keyring/2"
        self.assertEqual(oct(pw.stat().st_mode & 0o777), "0o600")
        self.assertEqual(len(pw.read_text()), 48)
        # launcher symlink
        self.assertEqual(os.readlink(self.real / ".local/bin/agy-2"), "agy-profile")

    def test_keyring_password_is_stable_across_syncs(self):
        m = load(self.real)
        m.cmd_add(["2"])
        pw = (self.real / ".local/state/agy-multi/keyring/2").read_text()
        m.cmd_sync()
        self.assertEqual((self.real / ".local/state/agy-multi/keyring/2").read_text(), pw)

    def test_lost_keyring_password_is_not_silently_replaced(self):
        m = load(self.real)
        m.cmd_add(["2"])
        (self.real / ".agy-homes/2/.local/share/keyrings/login.keyring").write_text("x")
        (self.real / ".local/state/agy-multi/keyring/2").unlink()
        m.cmd_sync()
        # a new password could never open the existing keyring: leave it missing for doctor to report
        self.assertFalse((self.real / ".local/state/agy-multi/keyring/2").exists())

    def test_symlinked_cli_dir_never_moves_real_conversations(self):
        m = load(self.real)
        (self.real / ".gemini/antigravity-cli/history.jsonl").write_text("real history\n")
        (self.real / ".gemini/antigravity-cli/conversations/c1").write_text("x")
        pg = self.real / ".agy-homes/2/.gemini"
        pg.mkdir(parents=True)
        os.symlink(str(self.real / ".gemini/antigravity-cli"), str(pg / "antigravity-cli"))  # old hand-made layout
        m.cmd_sync()
        rc = self.real / ".gemini/antigravity-cli"
        self.assertFalse((rc / "conversations").is_symlink())
        self.assertTrue((rc / "conversations/c1").exists())
        self.assertEqual((rc / "history.jsonl").read_text(), "real history\n")
        self.assertEqual([p for p in os.listdir(rc) if "local-bak" in p], [])
        self.assertFalse((pg / "antigravity-cli").is_symlink())

    def test_relative_gemini_symlink_is_replaced_not_followed(self):
        m = load(self.real)
        (self.real / ".gemini/antigravity-cli/history.jsonl").write_text("real\n")
        h = self.real / ".agy-homes/2"
        h.mkdir(parents=True)
        os.symlink("../../.gemini", str(h / ".gemini"))
        m.cmd_sync()
        self.assertFalse((h / ".gemini").is_symlink())
        self.assertEqual((self.real / ".gemini/antigravity-cli/history.jsonl").read_text(), "real\n")
        self.assertFalse((self.real / ".gemini/antigravity-cli/conversations").is_symlink())

    def test_summaries_cache_is_per_profile_and_never_moved_aside(self):
        # agy rewrites jetbox_summaries_proto.pb by replacing the file, so a shared link would be
        # turned into a real file on every save and moved aside by every sync
        m = load(self.real)
        m.cmd_sync(["2"])
        f = self.real / ".agy-homes/2/.gemini/antigravity-cli/jetbox_summaries_proto.pb"
        if f.is_symlink():
            f.unlink()
        f.write_text("profile cache")
        m.cmd_sync()
        self.assertEqual(f.read_text(), "profile cache")
        self.assertEqual([p for p in os.listdir(f.parent) if "local-bak" in p], [])

    def test_library_is_not_special_on_linux(self):
        m = load(self.real)
        m.cmd_sync(["2"])
        self.assertTrue((self.real / ".agy-homes/2/Library").is_symlink())

    def test_removed_real_entries_are_pruned(self):
        m = load(self.real)
        m.cmd_sync(["2"])
        (self.real / "code").rmdir()
        m.cmd_sync()
        self.assertFalse(os.path.lexists(self.real / ".agy-homes/2/code"))

    def test_settings_merge_newest_change_wins_and_trusted_workspaces_union(self):
        m = load(self.real)
        m.cmd_sync(["2"])
        real_s = self.real / ".gemini/antigravity-cli/settings.json"
        prof_s = self.real / ".agy-homes/2/.gemini/antigravity-cli/settings.json"
        self.assertEqual(json.loads(prof_s.read_text())["model"], "a")
        real_s.write_text(json.dumps({"model": "a", "trustedWorkspaces": ["/x"]}))
        prof_s.write_text(json.dumps({"model": "b", "trustedWorkspaces": ["/y"]}))
        os.utime(prof_s, (2e9, 2e9))
        m.cmd_sync()
        for f in (real_s, prof_s):
            d = json.loads(f.read_text())
            self.assertEqual(d["model"], "b")
            self.assertEqual(sorted(d["trustedWorkspaces"]), ["/x", "/y"])

    def test_bad_names_rejected(self):
        m = load(self.real)
        for bad in [".x", "a/b", ""]:
            with self.assertRaises(SystemExit):
                m.cmd_add([bad])

    def test_git_shim_strips_launcher_override(self):
        m = load(self.real)
        m.cmd_sync(["2"])
        shim = (self.real / ".agy-homes/.shims/git-credential-real").read_text()
        self.assertIn("-u GIT_CONFIG_COUNT", shim)
        self.assertIn('HOME="$real"', shim)
        self.assertIn('DBUS_SESSION_BUS_ADDRESS="$dbus"', shim)

    def test_accounts_reads_logs(self):
        m = load(self.real)
        m.cmd_sync(["2"])
        log = self.real / ".agy-homes/2/.gemini/antigravity-cli/log"
        log.mkdir(parents=True)
        (log / "cli-20261127_101010.log").write_text("x\nOAuth: authenticated successfully as b@x.com\n")
        self.assertEqual(m.last_login(self.real / ".agy-homes/2")[0], "b@x.com")
        self.assertEqual(m.last_login(self.real)[0], "(never signed in)")

    def test_accounts_uses_newest_log_of_any_agy_app_dir(self):
        m = load(self.real)
        cli = self.real / ".gemini/antigravity-cli/log"
        mon = self.real / ".gemini/antigravity-ide/log"
        for d in (cli, mon):
            d.mkdir(parents=True)
        (cli / "cli-20261124_000000.log").write_text("authenticated successfully as old@x.com\n")
        (mon / "cli-20261127_000000.log").write_text("authenticated successfully as new@x.com\n")
        os.utime(cli / "cli-20261124_000000.log", (1e9, 1e9))
        self.assertEqual(m.last_login(self.real)[0], "new@x.com")
        # the quota monitor's hub logs never name the account: they must not hide older sign-ins
        hub = self.real / ".gemini/antigravity-monitor/log"
        hub.mkdir(parents=True)
        for i in range(30):
            (hub / ("cli-20261128_%06d.log" % i)).write_text("Auth succeeded\n")
        self.assertEqual(m.last_login(self.real)[0], "new@x.com")


class ShareApp(Base):
    def setUp(self):
        super().setUp()
        app = self.real / ".gemini/antigravity"
        for d in ["conversations", "brain/app1", "daemon", "log"]:
            (app / d).mkdir(parents=True)
        (app / "conversations/app1.db").write_text("app")
        (app / "conversation_summaries.db").write_text("appdb")
        cli = self.real / ".gemini/antigravity-cli"
        (cli / "skills").mkdir()
        (cli / "skills/s1").write_text("skill")
        (cli / "history.jsonl").write_text("h\n")
        (cli / "brain/c1").mkdir(parents=True)
        (cli / "brain/c1/plan.md").write_text("p")
        self.m = load(self.real)
        self.m.cmd_share_app(["antigravity"])

    def test_cli_skills_and_history_reach_the_app_dir(self):
        app = self.real / ".gemini/antigravity"
        self.assertEqual((app / "skills/s1").read_text(), "skill")
        self.assertEqual((app / "history.jsonl").read_text(), "h\n")

    def test_profile_app_dir_shares_conversations_but_not_daemon(self):
        self.m.cmd_add(["2"])
        pa = self.real / ".agy-homes/2/.gemini/antigravity"
        self.assertEqual((pa / "conversations/app1.db").read_text(), "app")
        self.assertTrue((pa / "conversations").is_symlink())
        self.assertTrue((pa / "conversation_summaries.db").is_symlink())
        self.assertFalse(os.path.lexists(pa / "daemon"))  # hub discovery is per account
        self.assertFalse(os.path.lexists(pa / "log"))

    def test_settings_merged_into_app_dir(self):
        app_s = self.real / ".gemini/antigravity/settings.json"
        self.assertEqual(json.loads(app_s.read_text())["model"], "a")
        self.assertFalse(app_s.is_symlink())

    def test_cli_conversations_copied_once_never_overwritten(self):
        import sqlite3
        cli = self.real / ".gemini/antigravity-cli"
        for i in ("c1", "app1"):
            con = sqlite3.connect(str(cli / ("conversations/%s.db" % i)))
            con.execute("create table t(x)"); con.execute("insert into t values ('cli')"); con.commit(); con.close()
        self.m.cmd_share_app(["antigravity"])
        app = self.real / ".gemini/antigravity"
        con = sqlite3.connect(str(app / "conversations/c1.db"))
        self.assertEqual(con.execute("select x from t").fetchone()[0], "cli"); con.close()
        self.assertEqual((app / "conversations/app1.db").read_text(), "app")  # existing app copy kept
        self.assertEqual((app / "brain/c1/plan.md").read_text(), "p")

    def test_launcher_reads_the_shared_app_dir(self):
        self.assertEqual((self.real / ".local/state/agy-multi/app_data_dir").read_text().strip(), "antigravity")

    def test_share_app_off(self):
        self.m.cmd_share_app(["off"])
        self.assertFalse((self.real / ".local/state/agy-multi/app_data_dir").exists())


class MacKeychain(Base):
    def test_sync_never_touches_keychains_while_login_keychain_is_locked(self):
        m = load(self.real, "Darwin")
        calls = []
        m.keychain_unlocked = lambda path: False
        orig = m.subprocess.run
        m.subprocess.run = lambda *a, **k: calls.append(a)
        try:
            m.ensure_keychain(self.real / ".agy-homes/2")
        finally:
            m.subprocess.run = orig
        self.assertEqual(calls, [])

    def test_kc_unlocked_command_exit_code(self):
        m = load(self.real, "Darwin")
        m.keychain_unlocked = lambda path: True
        self.assertEqual(m.main(["agy-profiles", "kc-unlocked"]), 0)
        m.keychain_unlocked = lambda path: False
        self.assertEqual(m.main(["agy-profiles", "kc-unlocked"]), 1)


class MacMirrorSpec(Base):
    def test_keychains_never_linked_on_macos(self):
        m = load(self.real, "Darwin")
        h = self.real / ".agy-homes/2"
        m.mirror(m.REAL, h, m.MIRROR)  # build_home minus the keychain creation
        self.assertFalse((h / "Library").is_symlink())
        self.assertTrue((h / "Library/Preferences").is_symlink())
        self.assertFalse(os.path.lexists(h / "Library/Keychains"))
        self.assertTrue((h / ".local").is_symlink())


if __name__ == "__main__":
    unittest.main()
