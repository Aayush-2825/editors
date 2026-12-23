/** Starts downloads one after another, because a browser drops those that start together. */
export function saveFiles(files: readonly { url: string; fileName: string }[]) {
  files.forEach((file, index) =>
    setTimeout(() => {
      const link = document.createElement("a");
      Object.assign(link, { href: file.url, download: file.fileName, target: "_blank", rel: "noopener noreferrer" });
      document.body.append(link);
      link.click();
      link.remove();
    }, index * 180),
  );
}
