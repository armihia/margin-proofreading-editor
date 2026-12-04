import {getParser} from "@unified-latex/unified-latex-util-parse";

const citations = [
  "cite", "citep", "citet", "citealp", "citealt", "citeauthor", "citeyear",
  "citeyearpar", "Citep", "Citet", "Citeauthor", "Citealp", "Citealt",
  "autocite", "Autocite", "parencite", "Parencite", "textcite", "Textcite",
  "smartcite", "footcite", "supercite", "nocite"
];

// 保留现有渲染器需要的可选参数、星号及带花括号正文。
const parser = getParser({
  macros: {
    caption: {signature: "s o m"},
    subcaption: {signature: "s o m"},
    highlight: {signature: "m"},
    ...Object.fromEntries(citations.map(name => [name, {signature: "s o o m"}]))
  }
});

export function parse(source) {
  return parser.parse(source);
}
