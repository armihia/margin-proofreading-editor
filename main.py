from proofreader.server import STATIC, run


if __name__ == "__main__":
    vendor = STATIC / "vendor"
    if not all((vendor / name).is_file() for name in ("diff.js", "latex-parser.js")):
        raise SystemExit("缺少前端依赖。请在源码目录先运行 npm ci，再运行 npm run build:vendor。详见 README.md / README.en.md。")
    run()
