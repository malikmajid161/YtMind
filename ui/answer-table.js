export function stackAnswerTables(root) {
  for (const table of root.querySelectorAll("table")) {
    const headers = [...table.querySelectorAll("thead th")].map((cell) => cell.textContent.trim());
    const claimColumn = headers.findIndex((label) => /^claim\b/i.test(label));
    const headingColumn = claimColumn >= 0 ? claimColumn : headers[0] === "#" ? 1 : 0;
    const cards = document.createElement("div");
    cards.className = "workflow-answer-cards";
    for (const row of table.querySelectorAll("tbody tr")) {
      const cells = [...row.cells];
      if (!cells.length) continue;
      const card = document.createElement("article");
      const heading = document.createElement("h3");
      const title = cells[headingColumn] || cells[0];
      heading.append(...title.childNodes);
      card.append(heading);
      const fields = document.createElement("dl");
      for (const [index, cell] of cells.entries()) {
        if (cell === title || !cell.textContent.trim() || headers[index] === "#") continue;
        const label = headers[index] || "Detail";
        if (/hindi source|original script/i.test(label) && cell.textContent.includes("[English wording unavailable]")) continue;
        const term = document.createElement("dt");
        term.textContent = label;
        const value = document.createElement("dd");
        value.append(...cell.childNodes);
        fields.append(term, value);
      }
      if (fields.children.length) card.append(fields);
      cards.append(card);
    }
    if (cards.children.length) table.replaceWith(cards);
  }
}
