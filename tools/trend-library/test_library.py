"""python test_library.py  - uses a temporary folder, never the real library."""
import json, os, tempfile, unittest
import library as L

TODAY = "2026-12-15"


def sc_for(day, i=0):
    """A valid reel id posted on that day (the reverse of posted_from_sc)."""
    import datetime as D
    ms = int(D.datetime.fromisoformat(day + "T12:00:00+00:00").timestamp() * 1000) - 1314220021721
    n, s = (ms << 23) + i, ""
    for _ in range(11):
        s = L.ALPHA[n % 64] + s; n //= 64
    return s


class T(unittest.TestCase):
    def setUp(self):
        self.t = tempfile.TemporaryDirectory(); self.c = L.con(self.t.name)

    def tearDown(self):
        self.c.close(); self.t.cleanup()

    def fill(self, acct, n=10, views=1000):
        for i in range(n):
            L.add(self.c, dict(sc=sc_for("2026-11-01", hash(acct) % 9999 * 100 + i), acct=acct, views=views, seen_on=TODAY), TODAY)

    def get(self, sc):
        return next(r for r in L.scored(self.c, TODAY) if r["sc"] == sc)

    def test_real_reel_dates(self):
        self.assertEqual(L.posted_from_sc("DfYtjH2ts9p")[:10], "2026-11-06")
        self.assertEqual(L.posted_from_sc("DfDG_Q2x8I7")[:10], "2026-10-28")
        for bad in ("", None, "abc", "DfYtjH2ts9p/.."):
            self.assertRaises(ValueError, L.posted_from_sc, bad)

    def test_age_labels(self):
        for day, want in (("2026-12-01", "hot"), ("2026-11-30", "warm"), ("2026-10-31", "warm"), ("2026-10-30", "old")):
            s = L.add(self.c, dict(sc=sc_for(day), views=2_000_000), TODAY)
            self.assertEqual(self.get(s)["label"], want, day)

    def test_viral_needs_enough_reels_or_1m(self):
        self.fill("big"); self.fill("small", 3)
        a = L.add(self.c, dict(sc=sc_for("2026-12-02", 1), acct="big", views=100_000), TODAY)
        low = L.add(self.c, dict(sc=sc_for("2026-12-02", 3), acct="big", views=99_000), TODAY)
        self.assertFalse(self.get(low)["viral"])
        b = L.add(self.c, dict(sc=sc_for("2026-12-02", 2), acct="small", views=100_000), TODAY)
        self.assertTrue(self.get(a)["viral"]); self.assertEqual(self.get(a)["x"], 100.0)
        self.assertFalse(self.get(b)["viral"]); self.assertIsNone(self.get(b)["x"])

    def test_too_new_is_not_a_miss(self):
        s = L.add(self.c, dict(sc=sc_for("2026-12-14"), acct="a", views=10, opener="x", seen_on=TODAY), TODAY)
        self.assertTrue(self.get(s)["too_new"]); self.assertEqual(L.ideas(L.scored(self.c, TODAY), "opener"), [])

    def test_update_never_blanks_and_old_reading_never_wins(self):
        s = sc_for("2026-12-01")
        L.add(self.c, dict(sc=s, views=900, seen_on="2026-12-10", hook_text="Wait for it"), TODAY)
        L.add(self.c, dict(sc=s, views=500, seen_on="2026-12-05", hook_text=""), TODAY)
        r = self.get(s)
        self.assertEqual((r["views"], r["hook_text"], r["per_day"], r["speed_is"]), (900, "Wait for it", 80, "now"))

    def test_fresh_and_shared_ideas_rank_first(self):
        def v(day, acct, idea, i): L.add(self.c, dict(sc=sc_for(day, i), acct=acct, views=2_000_000, opener=idea), TODAY)
        for i in range(4): v("2026-12-05", "one", "one account", i)
        for i in range(4): v("2026-12-05", f"a{i}", "many accounts", 10 + i)
        for i in range(4): v("2026-01-05", f"b{i}", "last year", 20 + i)
        self.assertEqual([i["name"] for i in L.ideas(L.scored(self.c, TODAY), "opener")], ["many accounts", "one account", "last year"])

    def test_no_win_rate_from_winners_only(self):
        L.add(self.c, dict(sc=sc_for("2026-12-01"), acct="a", views=2_000_000, hook_type="h"), TODAY)
        s = L.add(self.c, dict(sc=sc_for("2026-12-02"), acct="a", views=10), TODAY)
        self.assertIsNone(L.ideas(L.scored(self.c, TODAY), "hook_type")[0]["hit"])
        L.add(self.c, dict(sc=s, hook_type="h"), TODAY)
        self.assertEqual(L.ideas(L.scored(self.c, TODAY), "hook_type")[0]["hit"], 50)

    def test_bad_batch_saves_nothing(self):
        f = os.path.join(self.t.name, "b.json")
        json.dump([dict(sc=sc_for("2026-12-01"), views=1), dict(sc=sc_for("2026-12-02"), vews=1)], open(f, "w"))
        with self.assertRaises(SystemExit):
            L.main(["add", f, "--dir", self.t.name])
        self.assertEqual(self.c.execute("select count(*) from reels").fetchone()[0], 0)

    def test_page_cannot_be_broken_by_captions(self):
        L.add(self.c, dict(sc=sc_for("2026-12-01"), views=2_000_000, hook_text="</script><img src=x onerror=alert(1)>"), TODAY)
        out, n = L.page(self.c, self.t.name, TODAY)
        html = open(out, encoding="utf-8").read()
        self.assertEqual(n, 1); self.assertNotIn("<img src=x", html); self.assertNotIn("/*DATA*/null", html)


if __name__ == "__main__":
    unittest.main()
