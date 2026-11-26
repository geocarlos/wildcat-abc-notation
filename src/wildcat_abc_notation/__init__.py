"""Wildcat ABC Notation - view, edit and play ABC music notation on Windows."""

__version__ = "0.1.0"


def main() -> None:
    import sys

    from .app import main as _main

    sys.exit(_main())
