import { describe, expect, it } from "vitest";
import { highlight, type SynKind } from "./syntax";

/** Morceaux colorés seulement, `sorte:texte`, pour des attentes lisibles. */
function marks(v: string, lang: string): string[] {
  return (highlight(v, lang) ?? []).filter((t) => t.k).map((t) => `${t.k as SynKind}:${t.v}`);
}

describe("highlight", () => {
  it("leaves unknown or missing languages as plain text", () => {
    expect(highlight("x = 1", "")).toBeNull();
    expect(highlight("x = 1", "suggestion")).toBeNull();
    expect(highlight("a".repeat(60_000), "js")).toBeNull();
  });

  it("keeps the whole text, token by token", () => {
    const src = 'const a = "x"; // note\nfoo(42);';
    expect((highlight(src, "js") ?? []).map((t) => t.v).join("")).toBe(src);
  });

  it("colours JavaScript / TypeScript", () => {
    expect(marks('const a: Foo = await load("x", 42); // done\n/* b */ `t${1}`', "ts")).toEqual([
      "kw:const",
      "type:Foo",
      "kw:await",
      "fn:load",
      'str:"x"',
      "num:42",
      "com:// done",
      "com:/* b */",
      "str:`t${1}`",
    ]);
  });

  it("colours Java with annotations and text blocks", () => {
    expect(marks('@Override\npublic String name() { return """\nhi\n"""; }', "java")).toEqual([
      "meta:@Override",
      "kw:public",
      "type:String",
      "fn:name",
      "kw:return",
      'str:"""\nhi\n"""',
    ]);
  });

  it("colours Terraform blocks, attributes and comments", () => {
    expect(marks('# infra\nresource "aws_s3_bucket" "logs" {\n  bucket = "logs"\n  count  = 2\n  force_destroy = true\n}', "terraform")).toEqual([
      "com:# infra",
      "kw:resource",
      'str:"aws_s3_bucket"',
      'str:"logs"',
      "attr:bucket",
      'str:"logs"',
      "kw:count",
      "num:2",
      "attr:force_destroy",
      "lit:true",
    ]);
  });

  it("colours YAML and JSON keys", () => {
    expect(marks("runs-on: ubuntu-latest # ci\non: push\nretries: 3", "yml")).toEqual([
      "attr:runs-on",
      "com:# ci",
      "attr:on",
      "attr:retries",
      "num:3",
    ]);
    expect(marks('{"a": "b", "n": null}', "json")).toEqual(['attr:"a"', 'str:"b"', 'attr:"n"', "lit:null"]);
  });

  it("reads shell: variables, single quotes without escapes, # only as a comment", () => {
    expect(marks("echo $HOME ${USER} 'a\\' # c\nx=$#", "bash")).toEqual(["kw:echo", "meta:$HOME", "meta:${USER}", "str:'a\\'", "com:# c"]);
  });

  it("tells characters from lifetimes and lone quotes", () => {
    expect(marks("fn f<'a>(x: &'a str) -> char { '\\n' }", "rust")).toEqual(["kw:fn", "meta:'a", "meta:'a", "str:'\\n'"]);
    expect(marks("char c = 'x'; // it's", "c")).toEqual(["kw:char", "str:'x'", "com:// it's"]);
    expect(marks("it's fine", "python")).toEqual([]);
  });

  it("colours SQL keywords whatever their case", () => {
    expect(marks("SELECT id FROM t where x = 'y' -- c", "sql")).toEqual(["kw:SELECT", "kw:FROM", "kw:where", "str:'y'", "com:-- c"]);
  });

  it("colours diffs line by line", () => {
    expect(highlight("@@ -1 +1 @@\n-old\n+new\n ctx", "diff")).toEqual([
      { k: "hunk", v: "@@ -1 +1 @@" },
      { k: null, v: "\n" },
      { k: "del", v: "-old" },
      { k: null, v: "\n" },
      { k: "add", v: "+new" },
      { k: null, v: "\n ctx" },
    ]);
  });

  it("colours XML / HTML tags, attributes and comments", () => {
    expect(marks('<!-- c --><a href="x">t</a>', "html")).toEqual(["com:<!-- c -->", "tag:<a", "attr:href", 'str:"x"', "tag:>", "tag:</a>"]);
  });

  it("accepts fence info like `ts title=\"x\"` or `{.js}`", () => {
    expect(highlight("let", "{.js}")).toEqual([{ k: "kw", v: "let" }]);
    expect(highlight("let", "JS,linenos")).toEqual([{ k: "kw", v: "let" }]);
  });
});
