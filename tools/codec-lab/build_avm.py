"""Build both AVM binaries from the exact pinned clean source revision."""

import argparse
import json
from pathlib import Path
import re
import subprocess

from corpus import DEFAULT_CACHE, LAB, sha256


def load_lock():
    return json.loads((LAB / "av2-lock.json").read_text(encoding="utf-8"))


def cmake_options(avm, target_cpu):
    return avm["cmakeProfiles"][target_cpu] + avm["cmakeOptions"]


def check_output(arguments, cwd=None):
    return subprocess.check_output(arguments, cwd=cwd, text=True, encoding="utf-8").strip()


def run(arguments, cwd=None):
    subprocess.run(arguments, cwd=cwd, check=True)


def find_binary(build, name):
    candidates = [
        build / directory / f"{name}{suffix}"
        for directory in ("Release", ".")
        for suffix in (".exe", "")
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    raise ValueError(f"CMake did not produce {name}")


def nasm_provenance(cache):
    match = re.search(r"^CMAKE_ASM_NASM_COMPILER:\w+=(.+)$", cache, re.MULTILINE)
    if not match:
        raise ValueError("CMake did not record its NASM executable")
    executable = Path(match.group(1))
    version = check_output([str(executable), "-v"])
    if not version.startswith("NASM version "):
        raise ValueError("The x86_64 profile requires NASM")
    return {"implementation": "nasm", "version": version, "sha256": sha256(executable)}


def build_avm(workspace, cmake, generator, jobs, target_cpu):
    lock = load_lock()["avm"]
    workspace.mkdir(parents=True, exist_ok=True)
    receipt = workspace / "receipt.json"
    receipt.unlink(missing_ok=True)
    source = workspace / "src"
    if not source.exists():
        run(["git", "clone", "--depth=1", "--branch", lock["tag"], lock["repository"], "src"], workspace)
    commit = check_output(["git", "rev-parse", "HEAD"], source)
    if commit != lock["commit"] or check_output(["git", "status", "--porcelain"], source):
        raise ValueError(f"AVM checkout must be clean and at {lock['commit']}, found {commit}")

    configure_args = ["-S", "src", "-B", "build", *cmake_options(lock, target_cpu)]
    if generator:
        configure_args += ["-G", generator]
    build_args = ["--build", "build", "--config", "Release", "--target", "avmenc", "avmdec", "--parallel", str(jobs)]
    run([cmake, *configure_args], workspace)
    run([cmake, *build_args], workspace)

    write_receipt(workspace, cmake, commit, lock["tag"], configure_args, build_args, target_cpu)


def write_receipt(workspace, cmake, commit, tag, configure_args, build_args, target_cpu):
    build = workspace / "build"
    cache = (build / "CMakeCache.txt").read_text(encoding="utf-8")
    if not re.search(rf"^AVM_TARGET_CPU:\w+={re.escape(target_cpu)}$", cache, re.MULTILINE):
        raise ValueError(f"CMake did not use the pinned {target_cpu} CPU target")
    tools = {}
    for name in ("avmenc", "avmdec"):
        exe = find_binary(build, name)
        tools[name] = {"file": exe.relative_to(workspace).as_posix(), "sha256": sha256(exe)}

    compiler = {}
    for file in (build / "CMakeFiles").glob("*/CMakeCCompiler.cmake"):
        compiler = dict(re.findall(
            r'set\(CMAKE_C_COMPILER_(ID|VERSION) "([^"]+)"\)',
            file.read_text(encoding="utf-8"),
        ))
    if not compiler.get("ID") or not compiler.get("VERSION"):
        raise ValueError("Missing CMake C compiler ID or version")
    build_receipt = {
        "schemaVersion": 1,
        "tag": tag,
        "commit": commit,
        "cmake": check_output([cmake, "--version"]).splitlines()[0],
        "compiler": compiler,
        "targetCpu": target_cpu,
        "assembler": nasm_provenance(cache) if target_cpu == "x86_64" else None,
        "configureArguments": configure_args,
        "buildArguments": build_args,
        "tools": tools,
    }
    receipt = workspace / "receipt.json"
    pending = receipt.with_suffix(".tmp")
    pending.write_text(json.dumps(build_receipt, indent=2) + "\n", encoding="utf-8")
    pending.replace(receipt)
    print(receipt)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", type=Path, default=DEFAULT_CACHE / "avm")
    parser.add_argument("--cmake", default="cmake")
    parser.add_argument("--generator", help="Optional CMake generator")
    parser.add_argument("--target-cpu", choices=tuple(load_lock()["avm"]["cmakeProfiles"]), default="generic")
    parser.add_argument("--jobs", type=int, default=4)
    args = parser.parse_args()
    if args.jobs < 1:
        parser.error("--jobs must be positive")
    try:
        build_avm(args.workspace.resolve(), args.cmake, args.generator, args.jobs, args.target_cpu)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        parser.exit(1, f"AVM build failed: {error}\n")


if __name__ == "__main__":
    main()
