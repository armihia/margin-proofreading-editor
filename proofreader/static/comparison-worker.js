importScripts("/vendor/diff.js", "/comparison.js");

self.onmessage = function (event) {
  const {id, before, after} = event.data;
  try {self.postMessage({id, segments: PaperComparison.compare(before, after)});}
  catch (error) {self.postMessage({id, error: error.message || "文段对比计算失败"});}
};
