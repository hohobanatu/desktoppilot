import os
import tempfile
import unittest

from atomic_write import write_text_atomic


class AtomicWriteTest(unittest.TestCase):
    def test_replaces_complete_content_without_temporary_files(self):
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "document.txt")
            write_text_atomic(path, "first\n")
            write_text_atomic(path, "second\n")
            with open(path, encoding="utf-8") as handle:
                self.assertEqual(handle.read(), "second\n")
            self.assertEqual(os.listdir(directory), ["document.txt"])


if __name__ == "__main__":
    unittest.main()
