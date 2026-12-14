// @ts-check
// Select a title such as "Ada Lovelace" and run the command: the selection
// gets the article's summary from Wikipedia's public REST API. The plugin can
// reach en.wikipedia.org and nothing else.

tessella.commands.add({
  id: "summary",
  name: "Insert the Wikipedia summary of the selection",
  run: async () => {
    const title = ((await tessella.editor.getSelection()) ?? "").trim();
    if (!title) {
      tessella.notice("Select a title first.");
      return;
    }
    const url = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, "_"))}`;
    const res = await tessella.net.fetch(url, { headers: { accept: "application/json" } });
    if (res.status !== 200) {
      tessella.notice(`Wikipedia answered ${res.status} for "${title}".`);
      return;
    }
    /** @type {{ title?: string, extract?: string, content_urls?: { desktop?: { page?: string } } }} */
    const page = JSON.parse(res.body);
    const link = page.content_urls?.desktop?.page ?? url;
    const quote = (page.extract ?? "").split("\n").map((l) => `> ${l}`).join("\n");
    await tessella.editor.replaceSelection(`${title}\n\n${quote}\n> — [Wikipedia: ${page.title ?? title}](${link})\n`);
  },
});
