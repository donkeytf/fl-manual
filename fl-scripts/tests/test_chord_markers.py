import unittest

import fakeflp

SCRIPT = "Chord labels as markers.pyscript"


def load(dialog_cls=fakeflp.ScriptDialogCaps, score=None):
    stub = fakeflp.make_stub(dialog_cls, score)
    return fakeflp.load_pyscript(SCRIPT, stub), stub


class NameChordTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.m, _ = load()

    def name(self, *p):
        return self.m.name_chord(p)

    def test_every_quality_on_c(self):
        cases = {
            "C": (60, 64, 67),
            "Cm": (60, 63, 67),
            "Cdim": (60, 63, 66),
            "Caug": (60, 64, 68),
            "Csus2": (60, 62, 67),
            "Csus4": (60, 65, 67),
            "C7": (60, 64, 67, 70),
            "Cmaj7": (60, 64, 67, 71),
            "Cm7": (60, 63, 67, 70),
            "Cm7b5": (60, 63, 66, 70),
            "Cdim7": (60, 63, 66, 69),
        }
        for expected, pitches in cases.items():
            self.assertEqual(self.name(*pitches), expected, expected)

    def test_other_roots_and_sharps(self):
        self.assertEqual(self.name(66, 70, 73), "F#")
        self.assertEqual(self.name(57, 60, 64), "Am")

    def test_triad_inversions_are_slash_chords(self):
        self.assertEqual(self.name(64, 67, 72), "C/E")
        self.assertEqual(self.name(67, 72, 76), "C/G")

    def test_seventh_inversions(self):
        self.assertEqual(self.name(64, 67, 70, 72), "C7/E")
        self.assertEqual(self.name(67, 70, 72, 76), "C7/G")
        self.assertEqual(self.name(70, 72, 76, 79), "C7/A#")
        self.assertEqual(self.name(64, 67, 71, 72), "Cmaj7/E")
        self.assertEqual(self.name(63, 67, 70, 72), "Cm7/D#")

    def test_relative_minor_seventh_reading(self):
        # C E G A is an Am7 in first inversion
        self.assertEqual(self.name(60, 64, 67, 69), "Am7/C")

    def test_sus_and_symmetric_chords(self):
        self.assertEqual(self.name(60, 65, 67), "Csus4")
        self.assertEqual(self.name(65, 67, 72), "Fsus2")
        self.assertEqual(self.name(64, 68, 72), "Eaug")  # bass is root

    def test_octave_doubling_and_order_ignored(self):
        self.assertEqual(self.name(67, 52, 60, 64, 79), "C/E")
        self.assertEqual(self.name(64, 60, 67, 76), "C")

    def test_unrecognised(self):
        self.assertIsNone(self.name(60, 64))
        self.assertIsNone(self.name(60, 61, 62))
        self.assertIsNone(self.name())
        self.assertIsNone(self.name(60, 60, 72))


class GroupingTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.m, _ = load()

    def test_onset_tolerance(self):
        notes = [(0, 60), (3, 64), (5, 67), (96, 62), (200, 65)]
        g = self.m.group_notes(notes, self.m.GROUP_ONSET, 96, tolerance=5)
        self.assertEqual(g, [(0, [60, 64, 67]), (96, [62]), (200, [65])])

    def test_onset_zero_tolerance_splits(self):
        g = self.m.group_notes([(0, 60), (1, 64)], self.m.GROUP_ONSET, 96, 0)
        self.assertEqual(len(g), 2)

    def test_onset_unsorted_input(self):
        g = self.m.group_notes([(96, 62), (0, 67), (0, 60)], self.m.GROUP_ONSET, 96)
        self.assertEqual(g, [(0, [60, 67]), (96, [62])])

    def test_per_beat(self):
        notes = [(0, 60), (40, 64), (95, 67), (96, 62), (200, 65)]
        g = self.m.group_notes(notes, self.m.GROUP_BEAT, 96)
        self.assertEqual(g, [(0, [60, 64, 67]), (96, [62]), (192, [65])])

    def test_per_bar_44_and_34(self):
        notes = [(0, 60), (200, 64), (384, 67)]
        g = self.m.group_notes(notes, self.m.GROUP_BAR, 96, tsnum=4, tsden=4)
        self.assertEqual(g, [(0, [60, 64]), (384, [67])])
        g = self.m.group_notes(notes, self.m.GROUP_BAR, 96, tsnum=3, tsden=4)
        self.assertEqual(g, [(0, [60, 64]), (288, [67])])

    def test_label_chords_skips_unrecognised(self):
        notes = [(0, 60), (0, 64), (0, 67), (96, 62)]
        self.assertEqual(
            self.m.label_chords(notes, self.m.GROUP_ONSET, 96), [(0, "C")]
        )


class ApplyEndToEndTests(unittest.TestCase):
    def build(self, dialog_cls=fakeflp.ScriptDialogCaps):
        m, stub = load(dialog_cls)
        score = stub.score
        for t, n in [(0, 60), (0, 64), (0, 67), (96, 62), (96, 65), (96, 69), (96, 72)]:
            score.addNote(fakeflp.Note(n, t))
        return m, score

    def run_script(self, m, **opts):
        form = m.createDialog()
        for k, v in opts.items():
            form.set(k, v)
        m.apply(form)
        return form

    def test_markers_added_with_prefix_and_time(self):
        m, score = self.build()
        self.run_script(m)
        got = [(x.time, x.name) for x in score.markers]
        # D F A C = Dm7
        self.assertEqual(got, [(0, "Chord: C"), (96, "Chord: Dm7")])

    def test_clear_removes_only_own_markers(self):
        m, score = self.build()
        foreign = fakeflp.Marker()
        foreign.time, foreign.name = 10, "Verse"
        score.addMarker(foreign)
        self.run_script(m)
        self.run_script(m)  # second run must not duplicate
        names = sorted(x.name for x in score.markers)
        self.assertEqual(names, ["Chord: C", "Chord: Dm7", "Verse"])

    def test_no_clear_keeps_earlier(self):
        m, score = self.build()
        self.run_script(m)
        self.run_script(m, **{"Clear earlier chord markers": False})
        self.assertEqual(len(score.markers), 4)

    def test_selection_restricts_notes(self):
        m, score = self.build()
        for n in score.notes[:3]:
            n.selected = True
        self.run_script(m)
        self.assertEqual([x.name for x in score.markers], ["Chord: C"])

    def test_per_bar_merges_chords(self):
        m, score = self.build()
        self.run_script(m, Grouping=2)
        # all 7 notes in bar 1: C E G D F A C -> pcs C D E F G A -> no chord
        self.assertEqual(score.markers, [])

    def test_lowercase_api_casing(self):
        m, score = self.build(fakeflp.ScriptDialogLower)
        self.run_script(m)
        self.assertEqual(len(score.markers), 2)


if __name__ == "__main__":
    unittest.main()
