import os
import sys
import zipfile

output = sys.argv[1]
root = sys.argv[2]
files = sys.argv[3:]
with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
    for relative in sorted(files):
        path = os.path.join(root, relative)
        with open(path, "rb") as handle:
            data = handle.read()
        info = zipfile.ZipInfo(relative, date_time=(2026, 1, 1, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = 0o100644 << 16
        archive.writestr(info, data)
