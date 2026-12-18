"""Command-line front end for PhotoVault's read-only first milestone."""

import argparse
import json
import socket
import sys
import threading
import webbrowser
from pathlib import Path
from typing import Optional, Sequence

from photovault.core import analyze_locations, build_report


def _format_bytes(value: int) -> str:
    amount = float(value)
    for unit in ("B", "KB", "MB", "GB", "TB", "PB"):
        if amount < 1024 or unit == "PB":
            return "{} {}".format(round(amount, 2), unit)
        amount /= 1024
    return "{} B".format(value)


def make_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=(
            "Scan selected folders or files and report exact duplicates. "
            "PhotoVault does not move or delete files."
        )
    )
    parser.add_argument(
        "locations",
        nargs="*",
        metavar="PATH",
        help="One or more folders or files to scan (including mounted drives).",
    )
    parser.add_argument(
        "--json-out",
        metavar="FILE",
        help="Write the full machine-readable report to FILE; use - for stdout.",
    )
    parser.add_argument(
        "--web",
        action="store_true",
        help="Start the local web interface instead of scanning in the terminal.",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=8765,
        help="Local web interface port (default: 8765).",
    )
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = make_parser().parse_args(argv)
    if args.web:
        if args.locations:
            make_parser().error("do not pass PATH arguments when using --web")
        if args.json_out:
            make_parser().error("--json-out cannot be used with --web")
        if not 1 <= args.port <= 65535:
            make_parser().error("--port must be between 1 and 65535")
        try:
            import uvicorn
        except ImportError:
            print(
                "Install the web dependencies with: pip install -r requirements.txt",
                file=sys.stderr,
            )
            return 1

        try:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as port_check:
                port_check.bind(("127.0.0.1", args.port))
        except OSError:
            suggested_port = 8766 if args.port == 65535 else args.port + 1
            print(
                "Port {} is already in use. Stop the existing PhotoVault server "
                "with Ctrl+C in its terminal, or start this one with --port {}.".format(
                    args.port, suggested_port
                ),
                file=sys.stderr,
            )
            return 1

        url = "http://127.0.0.1:{}/".format(args.port)
        threading.Timer(1.0, webbrowser.open, args=(url,)).start()
        uvicorn.run("photovault.web.app:app", host="127.0.0.1", port=args.port)
        return 0

    if not args.locations:
        make_parser().error("provide at least one PATH, or use --web")
    try:
        result = analyze_locations(args.locations)
    except KeyboardInterrupt:
        print("Scan cancelled. No files were changed.", file=sys.stderr)
        return 130

    report = build_report(result)
    scan = report["scan"]
    duplicates = report["duplicates"]

    summary_stream = sys.stderr if args.json_out == "-" else sys.stdout
    print("PhotoVault read-only scan", file=summary_stream)
    print("Locations: {}".format(len(scan["roots"])), file=summary_stream)
    for root in scan["roots"]:
        print("  {}".format(root), file=summary_stream)
    print(
        "Files scanned: {} ({})".format(
            scan["files_scanned"], _format_bytes(scan["total_bytes"])
        ),
        file=summary_stream,
    )
    print("Duplicate groups: {}".format(duplicates["group_count"]), file=summary_stream)
    print("Extra copies: {}".format(duplicates["extra_copies"]), file=summary_stream)
    print(
        "Potentially reclaimable: {}".format(
            _format_bytes(duplicates["potentially_reclaimable_bytes"])
        ),
        file=summary_stream,
    )
    print(
        "Scan complete: {}".format(
            "yes" if scan["complete"] else "no; review issues"
        ),
        file=summary_stream,
    )
    for index, group in enumerate(result.duplicate_groups, 1):
        print(
            "\nGroup {} ({}; SHA-256 {})".format(
                index, _format_bytes(group.size), group.sha256
            ),
            file=summary_stream,
        )
        for item in group.files:
            print("  {}".format(item.path), file=summary_stream)

    if args.json_out:
        output = json.dumps(report, indent=2, ensure_ascii=False) + "\n"
        if args.json_out == "-":
            print(output, end="")
        else:
            target = Path(args.json_out).expanduser()
            try:
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(output, encoding="utf-8")
                print("JSON report: {}".format(target.resolve()), file=summary_stream)
            except OSError as error:
                print("Could not write JSON report: {}".format(error), file=sys.stderr)
                return 1

    for issue in scan["issues"] + scan["hash_issues"]:
        print("Issue: {}: {}".format(issue["path"], issue["message"]), file=sys.stderr)

    return 0 if scan["complete"] else 2


if __name__ == "__main__":
    sys.exit(main())
