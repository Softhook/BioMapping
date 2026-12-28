#!/usr/bin/env python3
"""Tests must_check.py and break_check.py, which test the C tests."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import break_check
import must_check

C_TESTS = r"""
#define EXPECT_STOP(stmt) \
    do { stmt; assert(stopped); } while(0)
static int twice(int a) { return a * 2; }
static void check_twice(int a) { assert(twice(a) == a + a); }
static void test_direct(void) { if(twice(1)) { assert(1); } }
static void test_through_helper(void) { check_twice(3); }
static void test_through_macro(void) { EXPECT_STOP(twice(4)); }
static void test_nothing(void) { printf("assert(1) }"); /* assert(1); */ }
static void test_helper_without_check(void) { twice(5); }
int main(void) { test_direct(); }
"""

C_CODE = """
int f(int* a, int b) {
    if(a && b < 3) return -1;  // b > 4
    log_it("a + b");
    gps_log(a, "x");
    total += b;
    return true;
}
"""


class MustCheck(unittest.TestCase):
    def test_finds_the_tests_with_no_assert(self):
        self.assertEqual(must_check.without_checks(C_TESTS),
                         ["test_nothing", "test_helper_without_check"])


class BreakCheck(unittest.TestCase):
    def test_breaks_code_but_not_comments_strings_or_logging(self):
        found = break_check.breaks_in(C_CODE)
        self.assertEqual(sorted((line, what) for line, _, _, _, what in found),
                         [(3, "&& made ||"), (3, "< made >="), (3, "taken out"),
                          (4, "taken out"), (6, "taken out"), (7, "true made false")])
        _, start, end, text, _ = next(b for b in found if b[4] == "< made >=")
        self.assertIn("b >= 3", C_CODE[:start] + text + C_CODE[end:])

    def test_reads_the_build_lines(self):
        build, files = break_check.test_programs()["test_card_writer"]
        self.assertIn("-o build/test_card_writer", build)
        self.assertIn("cardputer/src/card_writer.c", files)  # the test #includes it


if __name__ == "__main__":
    unittest.main()
