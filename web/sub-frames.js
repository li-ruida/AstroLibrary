// Render only the current page of each observing session. Navigation in the viewer
// uses the full session, including frames that have no thumbnail on this page.
function mountSubFrames(container, collection, {thumbnailUrl, openLightbox, openFolder}) {
  const pageSize = 10;
  for (const group of collection?.groups || []) {
    const items = group.items || [];
    const section = document.createElement("section");
    section.className = "sub-group";
    const pages = Math.ceil(items.length / pageSize);
    let page = 0;
    const render = () => {
      const start = page * pageSize;
      const shown = items.slice(start, start + pageSize);
      section.innerHTML = `<div class="sub-group-head"><div><strong>${escapeHtml(group.date)}</strong><span>${escapeHtml(group.device)}</span></div><b>${group.raw} FITS · ${group.photos} 照片</b></div>
        <div class="sub-group-meta"><span>${escapeHtml(group.filters.join(" / ") || "未记录滤镜")}</span><button class="sub-open-folder" type="button" data-folder>在访达中打开</button></div>
        <div class="sub-thumbs">${shown.map((item, index) => `<button class="sub-thumb" type="button" data-frame="${start + index}" title="${escapeHtml(item.name)}"><img loading="lazy" src="${escapeHtml(thumbnailUrl(item))}" alt="${escapeHtml(item.name)}"></button>`).join("")}</div>
        ${pages > 1 ? `<div class="sub-pager"><span role="status">${start + 1}–${start + shown.length} / ${items.length} 张</span><button class="button secondary" data-step="-1" ${page === 0 ? "disabled" : ""}>上一页</button><button class="button secondary" data-step="1" ${page + 1 === pages ? "disabled" : ""}>下一页</button></div>` : ""}`;
    };
    section.addEventListener("click", event => {
      const button = event.target.closest("button");
      if (!button) return;
      if (button.hasAttribute("data-folder")) openFolder(group.folder);
      if (button.hasAttribute("data-frame")) openLightbox(items[Number(button.dataset.frame)], items);
      if (button.hasAttribute("data-step")) {
        page += Number(button.dataset.step);
        render();
        const same = section.querySelector(`[data-step="${button.dataset.step}"]`);
        (same.disabled ? section.querySelector("[data-step]:not(:disabled)") : same).focus();
      }
    });
    render();
    container.append(section);
  }
}
