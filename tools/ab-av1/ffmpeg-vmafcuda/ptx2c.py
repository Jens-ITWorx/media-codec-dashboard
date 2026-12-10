# Zet een PTX-bestand om naar een C-array MET afsluitende NUL-byte.
# cuModuleLoadData verwacht een NUL-terminated string; xxd --include voegt die niet toe.
import os, sys
src, out = sys.argv[1], sys.argv[2]
data = open(src, "rb").read() + b"\0"
import re; name = re.sub(r"[^A-Za-z0-9]", "_", src)  # zelfde naamgeving als xxd --include
with open(out, "w") as f:
    f.write("unsigned char %s[] = {\n" % name)
    for i in range(0, len(data), 12):
        f.write("  " + ", ".join("0x%02x" % b for b in data[i:i+12]) + ",\n")
    f.write("};\nunsigned int %s_len = %d;\n" % (name, len(data)))
