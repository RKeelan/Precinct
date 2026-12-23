import { expect, test } from "bun:test";
import { join } from "node:path";

const page = await Bun.file(join(import.meta.dir, "index.html")).text();

/** An attribute of each element that a selector finds, in document order. */
function attributes(selector: string, name: string) {
  const found: (string | null)[] = [];
  new HTMLRewriter()
    .on(selector, {
      element(element) {
        found.push(element.getAttribute(name));
      },
    })
    .transform(page);
  return found;
}

test("the controls run from the most general to the least", () => {
  expect(attributes("#controls > *, #more > *", "id")).toEqual([
    "file-field",
    "subject-field",
    "view-select",
    "level-field",
    "cut-field",
    "more-button",
    "more",
    "scene-field",
    "camera-field",
    "reset-view",
  ]);
});

test("the views run from Free, the default, to Walk", () => {
  expect(attributes("#view-select input", "value")).toEqual([
    "free",
    "three-quarters",
    "floor-plan",
    "walk",
  ]);
  expect(attributes("#view-select input[checked]", "value")).toEqual(["free"]);
  expect(
    attributes('#view-select input[value="three-quarters"]', "aria-label"),
  ).toEqual(["3/4, three-quarters"]);
  expect(attributes("#view-select input", "aria-keyshortcuts")).toEqual([
    "1",
    "2",
    "3",
    "4",
  ]);
});

test("the controls in the bar have a name and a title, and those under More a caption", () => {
  const names = ["Precinct", "Building", "Level"];
  expect(attributes("#controls .field select", "aria-label")).toEqual(names);
  expect(attributes("#controls .field select", "title")).toEqual([
    "Precinct",
    "Building (Home or End)",
    "Level (Page Up or Page Down)",
  ]);
  const captions: string[] = [];
  new HTMLRewriter()
    .on("#more label .caption", {
      text({ text }) {
        if (text !== "") captions.push(text);
      },
    })
    .transform(page);
  expect(captions).toEqual(["Scene", "Saved view"]);
});
