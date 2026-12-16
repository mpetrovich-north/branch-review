import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { classifyFile, groupFilesByType, type FileType } from "../src/fileTypes.js";
import type { DiffFile } from "../src/types.js";

describe("classifyFile", () => {
  const cases: { title: string; type: FileType; paths: string[] }[] = [
    {
      title: "when the path is a lock file then it is generated",
      type: "generated",
      paths: [
        "package-lock.json",
        "web/yarn.lock",
        "pnpm-lock.yaml",
        "uv.lock",
        "poetry.lock",
        "Cargo.lock",
        "Gemfile.lock",
        "go.sum",
        "bun.lockb",
        "infra/.terraform.lock.hcl",
      ],
    },
    {
      title: "when the path is build output or a machine written file then it is generated",
      type: "generated",
      paths: [
        "public/app.min.js",
        "public/app.min.css",
        "public/app.js.map",
        "test/__snapshots__/view.snap",
        "src/view.snap",
        "dist/index.js",
        "packages/ui/build/index.js",
        "src/__generated__/types.ts",
        "src/api.generated.ts",
        "src/api_generated.ts",
        "proto/user.pb.go",
        "proto/user_pb2.py",
        "proto/user_pb2_grpc.py",
      ],
    },
    {
      title: "when the path is a test directory or test file name then it is a test",
      type: "tests",
      paths: [
        "test/helpers.ts",
        "tests/test_api.py",
        "src/__tests__/view.tsx",
        "spec/models/user_spec.rb",
        "e2e/login.ts",
        "src/view.test.ts",
        "src/view.spec.tsx",
        "api/test_orders.py",
        "api/orders_test.py",
        "server/handler_test.go",
        "api/conftest.py",
        "tests/fixtures/users.json",
      ],
    },
    {
      title: "when the path is a config file then it is configuration",
      type: "configuration",
      paths: [
        "package.json",
        "tsconfig.json",
        "tsconfig.app.json",
        ".oxlintrc.json",
        "docker-compose.yml",
        "config.yaml",
        "pyproject.toml",
        "setup.ini",
        ".env",
        ".env.local",
        "infra/main.tf",
        "infra/prod.tfvars",
        "infra/providers.hcl",
        "data/rates.csv",
        "data/rates.tsv",
        "Dockerfile",
        "Dockerfile.dev",
        "api/app.dockerfile",
        "Makefile",
        "vite.config.ts",
        "tailwind.config.js",
        ".editorconfig",
        ".gitignore",
        ".dockerignore",
        ".prettierrc",
        ".eslintrc.cjs",
        ".github/workflows/ci.yml",
        ".circleci/config.yml",
        "Jenkinsfile",
      ],
    },
    {
      title: "when the path is code in a common language then it is source",
      type: "source",
      paths: [
        "src/App.tsx",
        "src/index.ts",
        "src/types.d.ts",
        "src/main.js",
        "src/view.jsx",
        "api/app.py",
        "cmd/main.go",
        "src/lib.rs",
        "src/Main.java",
        "src/Main.kt",
        "lib/user.rb",
        "src/Row.svelte",
        "src/Row.vue",
        "src/App.css",
        "src/App.scss",
        "public/index.html",
        "db/schema.sql",
        "scripts/deploy.sh",
      ],
    },
    {
      title: "when the path is docs, an image, or unknown then it is other",
      type: "other",
      paths: [
        "README.md",
        "docs/guide.mdx",
        "notes.txt",
        "public/logo.png",
        "public/icon.svg",
        "LICENSE",
        "CMakeLists.txt",
      ],
    },
  ];

  for (const { title, type, paths } of cases) {
    it(title, () => {
      const actual = paths.map((path) => [path, classifyFile(path)]);
      const expected = paths.map((path) => [path, type]);

      assert.deepEqual(actual, expected);
    });
  }

  it("when a file is generated and also under a test directory then it is generated", () => {
    assert.equal(classifyFile("tests/__snapshots__/view.snap"), "generated");
    assert.equal(classifyFile("tests/api.generated.ts"), "generated");
  });

  it("when a file is a test and also config shaped then it is a test", () => {
    assert.equal(classifyFile("tests/fixtures/users.json"), "tests");
    assert.equal(classifyFile("src/vite.config.test.ts"), "tests");
  });

  it("when a file is config and also source shaped then it is configuration", () => {
    assert.equal(classifyFile("vite.config.ts"), "configuration");
    assert.equal(classifyFile(".eslintrc.cjs"), "configuration");
  });

  it("when the directory name only contains a test word then it is not a test", () => {
    assert.equal(classifyFile("src/latest/view.ts"), "source");
    assert.equal(classifyFile("src/contest.ts"), "source");
  });

  it("when the path uses upper case then it is still classified", () => {
    assert.equal(classifyFile("Tests/Helpers.ts"), "tests");
    assert.equal(classifyFile("DIST/App.JS"), "generated");
    assert.equal(classifyFile("SRC/APP.TS"), "source");
  });
});

describe("groupFilesByType", () => {
  it("when files have mixed types then groups follow the fixed section order and hide empty sections", () => {
    const files = [
      buildFile("README.md"),
      buildFile("package.json"),
      buildFile("src/a.ts"),
      buildFile("uv.lock"),
      buildFile("test/a.test.ts"),
    ];

    const groups = groupFilesByType(files);

    const sections = groups.map((group) => [group.label, group.files.map((file) => file.path)]);
    assert.deepEqual(sections, [
      ["Source", ["src/a.ts"]],
      ["Tests", ["test/a.test.ts"]],
      ["Generated", ["uv.lock"]],
      ["Configuration", ["package.json"]],
      ["Other", ["README.md"]],
    ]);
  });

  it("when a section has several files then they keep the diff order", () => {
    const files = [buildFile("src/z.ts"), buildFile("docs/a.md"), buildFile("src/a.ts")];

    const groups = groupFilesByType(files);

    const sourcePaths = groups[0]!.files.map((file) => file.path);
    assert.deepEqual(sourcePaths, ["src/z.ts", "src/a.ts"]);
  });

  it("when only one type is present then only that section is returned", () => {
    const groups = groupFilesByType([buildFile("a.json")]);

    const types = groups.map((group) => group.type);
    assert.deepEqual(types, ["configuration"]);
  });

  it("when there are no files then no sections are returned", () => {
    const groups = groupFilesByType([]);

    assert.deepEqual(groups, []);
  });
});

function buildFile(path: string): DiffFile {
  return { path, oldPath: null, status: "modified", lines: [] };
}
