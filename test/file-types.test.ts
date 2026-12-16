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
        "config.yaml",
        "pyproject.toml",
        "setup.ini",
        ".env",
        ".env.local",
        "data/rates.csv",
        "data/rates.tsv",
        "services/ai/code/requirements.txt",
        "Makefile",
        "vite.config.ts",
        "tailwind.config.js",
        ".editorconfig",
        ".gitignore",
        ".dockerignore",
        ".prettierrc",
        ".eslintrc.cjs",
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
        "src/index.html",
        "scripts/deploy.sh",
      ],
    },
    {
      title: "when the path is docs or an agent notes directory then it is docs",
      type: "docs",
      paths: [
        "README.md",
        "docs/guide.mdx",
        "notes.txt",
        "docs/architecture.mmd",
        "docs/index.rst",
        ".github/pull_request_template.md",
        "services/cost/lambdas/ingest/README.md",
        ".north-os/specs/PD-1689/spec.json",
        ".agent-os/product/roadmap.md",
        ".planning/phase-1.md",
        ".agents/skills/tdd/SKILL.md",
        ".claude/settings.json",
      ],
    },
    {
      title: "when the path is infrastructure as code or a deploy pipeline then it is infrastructure",
      type: "infrastructure",
      paths: [
        "infra/main.tf",
        "infra/prod.tfvars",
        "infra/providers.hcl",
        "infra/vpc.tftest.hcl",
        "services/cost/terraform/README.md",
        "services/cost/terraform/modules/queue/main.tf",
        "deploy/helm/values.yaml",
        "cloudformation/stack.json",
        "Dockerfile",
        "Dockerfile.dev",
        "api/app.dockerfile",
        "docker-compose.yml",
        "docker-compose.override.yml",
        ".github/workflows/ci.yml",
        ".github/workflows/scripts/notify.sh",
        ".github/dependabot.yml",
      ],
    },
    {
      title: "when the path is a stylesheet or design token file then it is styles",
      type: "styles",
      paths: [
        "src/App.css",
        "src/App.scss",
        "src/theme.sass",
        "src/theme.less",
        "frontend/web/src/styles/tokens.json",
        "design/tokens.colors.json",
        "public/theme.css",
      ],
    },
    {
      title: "when the path is an image, font, archive, media, or under a static directory then it is assets",
      type: "assets",
      paths: [
        "public/logo.png",
        "public/icon.svg",
        "src/photo.jpg",
        "src/photo.jpeg",
        "src/anim.gif",
        "src/hero.webp",
        "src/favicon.ico",
        "src/hero.avif",
        "fonts/Inter.woff2",
        "fonts/Inter.woff",
        "fonts/Inter.ttf",
        "fonts/Inter.otf",
        "fonts/Inter.eot",
        "exports/report.pdf",
        "exports/bundle.zip",
        "media/demo.mp4",
        "public/index.html",
        "frontend/web/static/robots.txt",
        "frontend/web/src/lib/assets/logo.ts",
      ],
    },
    {
      title: "when the path is SQL, a migration, an API mapping, or a spec file then it is migrations and data",
      type: "migrations",
      paths: [
        "db/schema.sql",
        "services/cost/migrations/0001_init.py",
        "services/cost/lambdas/ingest/migrations.py",
        "docs/Cost_API_Permissions_Mapping.csv",
        "services/cost/Cost_API_Permissions_Mapping.csv",
        "services/cost/saved_view_table_schema.json",
        "api/north.postman_collection.json",
        "api/swagger.yaml",
        "api/swagger-v2.yml",
        "api/openapi.json",
        "api/openapi.yaml",
      ],
    },
    {
      title: "when the path is unknown then it is other",
      type: "other",
      paths: ["LICENSE", "CMakeLists.txt"],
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

  it("when a file is a Terraform or Dockerfile then it is infrastructure and not configuration", () => {
    assert.equal(classifyFile("infra/main.tf"), "infrastructure");
    assert.equal(classifyFile("Dockerfile"), "infrastructure");
    assert.equal(classifyFile("Makefile"), "configuration");
  });

  it("when a CSV is not a permissions mapping then it stays configuration", () => {
    assert.equal(classifyFile("data/rates.csv"), "configuration");
    assert.equal(classifyFile("data/migrations/rates.csv"), "migrations");
  });

  it("when a file sits in a more specific group and a docs directory then the specific group wins", () => {
    assert.equal(classifyFile("docs/schema.sql"), "migrations");
    assert.equal(classifyFile("docs/site.css"), "styles");
    assert.equal(classifyFile("docs/diagram.png"), "assets");
    assert.equal(classifyFile("docs/package-lock.json"), "generated");
    assert.equal(classifyFile("docs/guide.test.ts"), "tests");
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
      ["Docs", ["README.md"]],
    ]);
  });

  it("when every type is present then sections follow the full fixed order", () => {
    const files = [
      buildFile("LICENSE"),
      buildFile("db/schema.sql"),
      buildFile("public/logo.png"),
      buildFile("src/App.css"),
      buildFile("infra/main.tf"),
      buildFile("README.md"),
      buildFile("package.json"),
      buildFile("uv.lock"),
      buildFile("test/a.test.ts"),
      buildFile("src/a.ts"),
    ];

    const groups = groupFilesByType(files);

    const labels = groups.map((group) => group.label);
    assert.deepEqual(labels, [
      "Source",
      "Tests",
      "Generated",
      "Configuration",
      "Docs",
      "Infrastructure",
      "Styles",
      "Assets",
      "Migrations and data",
      "Other",
    ]);
  });

  it("when a section has several files then they are sorted alphabetically by path", () => {
    const files = [buildFile("src/z.ts"), buildFile("docs/a.md"), buildFile("src/a.ts")];

    const groups = groupFilesByType(files);

    const sourcePaths = groups[0]!.files.map((file) => file.path);
    assert.deepEqual(sourcePaths, ["src/a.ts", "src/z.ts"]);
  });

  it("when files in different directories are listed then they are sorted by file name before directory", () => {
    const files = [buildFile("web/schema.ts"), buildFile("api/z.ts"), buildFile("lib/a.ts"), buildFile("api/schema.ts")];

    const groups = groupFilesByType(files);

    const sourcePaths = groups[0]!.files.map((file) => file.path);
    assert.deepEqual(sourcePaths, ["lib/a.ts", "api/schema.ts", "web/schema.ts", "api/z.ts"]);
  });

  it("when a section has numbered names then consecutive numbers are ordered numerically", () => {
    const files = [buildFile("src/a10.ts"), buildFile("src/a9.ts"), buildFile("src/v2/x.ts")];

    const groups = groupFilesByType(files);

    const sourcePaths = groups[0]!.files.map((file) => file.path);
    assert.deepEqual(sourcePaths, ["src/a9.ts", "src/a10.ts", "src/v2/x.ts"]);
  });

  it("when a section has upper and lower case names then they are sorted ignoring case", () => {
    const files = [buildFile("src/B.ts"), buildFile("src/a.ts")];

    const groups = groupFilesByType(files);

    const sourcePaths = groups[0]!.files.map((file) => file.path);
    assert.deepEqual(sourcePaths, ["src/a.ts", "src/B.ts"]);
  });

  it("when two paths differ only by case then the raw path breaks the tie", () => {
    const files = [buildFile("src/a.ts"), buildFile("src/A.ts")];

    const groups = groupFilesByType(files);

    const sourcePaths = groups[0]!.files.map((file) => file.path);
    assert.deepEqual(sourcePaths, ["src/A.ts", "src/a.ts"]);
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
