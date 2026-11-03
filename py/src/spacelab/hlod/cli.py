"""spacelab hlod build | verify | fixtures"""

import argparse
import json
import random
import sys

from .build import DEFAULTS, BuildError, build
from .hilbert import xy2d_scalar


def _build(args) -> int:
    columns = [c for c in (args.columns or "").split(",") if c]
    try:
        build(args.input, args.output, gene_col=args.gene_col, x_col=args.x_col,
              y_col=args.y_col, id_col=args.id_col or None, columns=columns, P=args.P, K=args.K,
              g=args.g, seed=args.seed, chunk=args.chunk, shard=args.shard,
              index_location=args.index_location, tmpdir=args.tmpdir)
    except BuildError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    return 0


def _verify(args) -> int:
    from .verify import verify

    rep = verify(args.store, roi_samples=args.roi_samples, seed=args.seed)
    for note in rep.notes:
        print(note)
    for f in rep.failures:
        print(f"FAIL {f}", file=sys.stderr)
    print("verify: ok" if rep.ok else f"verify: {len(rep.failures)} failure(s)")
    return 0 if rep.ok else 1


def fixtures(n: int = 1000, seed: int = 0) -> list[dict]:
    rng = random.Random(seed)
    out = []
    for i in range(n):
        order = 16 if i < 100 else rng.randint(1, 16)
        side = 1 << order
        x, y = rng.randrange(side), rng.randrange(side)
        out.append({"order": order, "x": x, "y": y, "d": xy2d_scalar(order, x, y)})
    return out


def _fixtures(args) -> int:
    with open(args.out, "w") as f:
        json.dump(fixtures(), f, separators=(",", ":"))
        f.write("\n")
    print(f"wrote {args.out}")
    return 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="spacelab hlod",
                                 description="Hilbert additive-LOD transcript store")
    sub = ap.add_subparsers(dest="cmd", required=True)

    b = sub.add_parser("build", help="build a store from a parquet table")
    b.add_argument("--input", required=True, help="parquet file or directory of parts")
    b.add_argument("--output", required=True)
    b.add_argument("--gene-col", default="feature_name")
    b.add_argument("--x-col", default="x")
    b.add_argument("--y-col", default="y")
    b.add_argument("--id-col", default="transcript_id", help="'' to hash (gene, x, y) instead")
    b.add_argument("--columns", default="", help="comma-separated co-sorted extra columns")
    for flag in ("P", "K", "g", "seed", "chunk", "shard"):
        b.add_argument(f"--{flag}", type=int, default=DEFAULTS[flag])
    b.add_argument("--index-location", choices=["start", "end"], default=DEFAULTS["index_location"])
    b.add_argument("--tmpdir", default=None)
    b.set_defaults(fn=_build)

    v = sub.add_parser("verify", help="check a built store; exits non-zero on failure")
    v.add_argument("store")
    v.add_argument("--roi-samples", type=int, default=50)
    v.add_argument("--seed", type=int, default=7)
    v.set_defaults(fn=_verify)

    f = sub.add_parser("fixtures", help="write Hilbert test vectors for the TypeScript tests")
    f.add_argument("--out", required=True)
    f.set_defaults(fn=_fixtures)

    args = ap.parse_args(argv)
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
