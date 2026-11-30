/**
 * App bootstrap: event wiring and the two remaining view-level behaviours
 * (image zoom). All rendering lives in ui/, all actions in features/.
 */

import { invoke } from "@tauri-apps/api/core";
import { wireProxySettings } from "./features/http-proxy";
import { state } from "./state";
import { items as itemsApi, misc } from "./api";
import {
  renderItemDetail,
  loadItems,
  updateToggleButtonStates,
} from "./ui/render";
import { setFilter, showTagSelector, updateFilterTabs } from "./ui/filters";
import { attachMenu, closeMenu } from "./ui/menu";
import { initColumnLayout } from "./ui/layout";
import { initReadingLayout } from "./ui/reading-layout";
import {
  loadSubscriptions,
  refreshAllFeeds,
  searchItems,
  importOpml,
  exportOpml,
  exportFavoriteBookmarks,
  openAddFeedModal,
  closeAddFeedModal,
  addSubscription,
  markAllAsRead,
  markAsRead,
  toggleFavorite,
  toggleReadLater,
  toggleUseWebsite,
  cancelIgnoreTimer,
} from "./features/actions";
import {
  handleTranslateAction,
  classifyItem,
  openAiSettingsModal,
  closeAiSettingsModal,
  openRecommendations,
  closeRecommendModal,
} from "./features/ai";
import {
  closeTagManager,
  createTagFromForm,
  clusterTags,
} from "./features/tags";
import {
  loadChromaConfig,
  findSimilarArticles,
  saveChromaConfig,
  enableAndIndexChroma,
  updateChromaSaveButton,
  openChromaSettingsModal,
  closeChromaSettingsModal,
  reindexChroma,
  chromaHealthCheck,
  toggleSearchMode,
} from "./features/chroma";
import { success as toastSuccess, error as toastError } from "./toast";
import { initAiActivity } from "./ui/ai-activity";

const S = state;

type TagChangeDetail =
  | { kind: "rename"; oldName: string; newName: string | null }
  | { kind: "merge"; canonicalName: string; members: string[] }
  | { kind: "delete"; name: string };

async function refreshAfterTagChange(detail: TagChangeDetail) {
  if (S.currentFilter === "tag" && S.currentTagFilter) {
    if (detail.kind === "rename" && S.currentTagFilter === detail.oldName) {
      S.currentTagFilter = detail.newName;
    } else if (
      detail.kind === "merge"
      && detail.members.includes(S.currentTagFilter)
    ) {
      S.currentTagFilter = detail.canonicalName;
    } else if (detail.kind === "delete" && S.currentTagFilter === detail.name) {
      S.currentTagFilter = null;
    }

    if (!S.currentTagFilter) {
      S.currentFilter = "all";
    }
    updateFilterTabs();
  }

  const selectedId = S.selectedItem?.id ?? null;
  await loadItems();
  if (selectedId === null || S.selectedItem?.id !== selectedId) return;
  try {
    const refreshed = await itemsApi.get(selectedId);
    if (S.selectedItem?.id === selectedId) {
      S.selectedItem = refreshed;
      renderItemDetail(refreshed);
    }
  } catch (error) {
    console.error("Failed to refresh selected item after tag change:", error);
  }
}

// 初始化
async function init() {
  void initAiActivity();
  await loadSubscriptions();
  await loadItems();

  // 拦截所有链接点击，在系统浏览器中打开。
  // 仅放行 http(s):，过滤 placeholder '#' 链接和 target=_self 的内部链接。
  document.addEventListener("click", (e) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    const link = target.closest("a");
    if (!link) return;
    const href = link.getAttribute("href") || "";
    if (!href || href === "#" || link.target === "_self") return;
    // In-article jump (heading anchors from the source HTML): scroll instead of
    // navigating the app shell or opening the system browser.
    if (link.hasAttribute("data-article-anchor")) {
      e.preventDefault();
      const id = href.replace(/^#/, "");
      const target = id ? document.getElementById(id) : null;
      target?.scrollIntoView({ block: "start", behavior: "auto" });
      return;
    }
    if (!/^https?:\/\//i.test(href)) return;
    e.preventDefault();
    misc.openUrl(href);
  });

  // 列宽恢复 + 折叠/拖动
  initColumnLayout(document.querySelector(".app-container") as HTMLElement);

  // 阅读布局：Quiet Desk 默认；Reading Room 可选；Parallel 仅在翻译时出现
  initReadingLayout();
  document.addEventListener("reading-layout-change", () => {
    if (S.selectedItem) renderItemDetail(S.selectedItem);
  });

  // 主题恢复 + 色板切换
  const currentTheme = localStorage.getItem("rss.theme") || "paper";
  applyTheme(currentTheme);
  document.querySelectorAll<HTMLButtonElement>(".theme-swatch").forEach((swatch) => {
    if (swatch.dataset.theme === currentTheme) swatch.classList.add("active");
    swatch.addEventListener("click", () => {
      const theme = swatch.dataset.theme || "paper";
      applyTheme(theme);
      localStorage.setItem("rss.theme", theme);
      document.querySelectorAll<HTMLButtonElement>(".theme-swatch").forEach(s =>
        s.classList.toggle("active", s === swatch));
      closeMenu();
      toastSuccess(`Theme: ${theme}`);
    });
  });

  // 事件监听
  document.getElementById("add-feed-btn")?.addEventListener("click", openAddFeedModal);

  // 溢出菜单(⋯)——把不常用的操作收进去
  const menuActionHandlers: Record<string, () => void> = {
    "import-opml": () => importOpml(),
    "export-opml": () => exportOpml(),
    "export-bookmarks": () => exportFavoriteBookmarks(),
    "proxy-settings": wireProxySettings(),
    "mark-all-read": () => markAllAsRead(),
    "chroma-settings": () => openChromaSettingsModal(),
    "classify": () => { if (S.selectedItem) classifyItem(S.selectedItem); },
    "similar": () => findSimilarArticles(),
    "ai-settings": () => openAiSettingsModal(),
  };
  const attach = (btnId: string, menuId: string) => {
    const btn = document.getElementById(btnId);
    const menu = document.getElementById(menuId);
    if (btn && menu) attachMenu({ button: btn, menu, onAction: (a) => menuActionHandlers[a]?.() });
  };
  attach("sidebar-menu-btn", "sidebar-menu");
  attach("items-menu-btn", "items-menu");
  attach("detail-menu-btn", "detail-menu");

  // 刷新所有订阅 - 防抖由 refreshAllFeeds 内部 in-progress 标志处理
  document.getElementById("refresh-all-btn")?.addEventListener("click", () => {
    refreshAllFeeds();
  });

  // 筛选标签
  document.querySelectorAll(".filter-tab").forEach(tab => {
    tab.addEventListener("click", () => {
      const filter = tab.getAttribute("data-filter") as typeof S.currentFilter;
      if (filter === "tag") {
        // For tag filter, show the in-DOM tag picker anchored to the tab
        showTagSelector(tab as HTMLElement);
      } else if (filter === "unread" && S.currentFilter === "today") {
        // Special case: clicking Unread while in Today mode toggles "Today + Unread"
        S.unreadFilterEnabled = !S.unreadFilterEnabled;
        updateFilterTabs();
        loadItems();
      } else {
        setFilter(filter);
      }
    });
  });

  // AI 推荐阅读(手动触发)
  document.getElementById("recommend-btn")?.addEventListener("click", openRecommendations);
  const recommendModal = document.getElementById("recommend-modal");
  recommendModal?.querySelector(".close-modal")?.addEventListener("click", closeRecommendModal);
  recommendModal?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) {
      closeRecommendModal();
    }
  });

  // Tag manager
  const tagModal = document.getElementById("tag-manager-modal");
  tagModal?.querySelector(".close-modal")?.addEventListener("click", closeTagManager);
  tagModal?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) closeTagManager();
  });
  document.getElementById("tag-create-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    void createTagFromForm();
  });
  document.getElementById("cluster-tags-btn")?.addEventListener("click", () => {
    void clusterTags();
  });
  window.addEventListener("rss-tags-changed", (event) => {
    void refreshAfterTagChange((event as CustomEvent<TagChangeDetail>).detail);
  });

  // 搜索
  let searchTimeout: number;
  document.getElementById("search-input")?.addEventListener("input", (e) => {
    window.clearTimeout(searchTimeout);
    searchTimeout = window.setTimeout(() => {
      searchItems((e.target as HTMLInputElement).value);
    }, 300);
  });

  // 添加订阅表单
  document.getElementById("add-feed-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const url = (document.getElementById("feed-url") as HTMLInputElement).value;
    const title = (document.getElementById("feed-title") as HTMLInputElement).value;
    const website_url = (document.getElementById("website-url") as HTMLInputElement).value;
    const rsshub_url = (document.getElementById("rsshub-url") as HTMLInputElement).value;
    const use_website = (document.getElementById("use-website") as HTMLInputElement).checked;

    addSubscription({ url, title: title || undefined, website_url: website_url || undefined, rsshub_url: rsshub_url || undefined, use_website });
  });

  document.querySelector(".cancel-btn")?.addEventListener("click", closeAddFeedModal);
  document.querySelector(".close-modal")?.addEventListener("click", closeAddFeedModal);

  // AI settings modal close buttons
  const aiModal = document.getElementById("ai-settings-modal");
  aiModal?.querySelector(".close-modal")?.addEventListener("click", closeAiSettingsModal);
  aiModal?.querySelector(".cancel-btn")?.addEventListener("click", closeAiSettingsModal);

  // ChromaDB settings
  const chromaModal = document.getElementById("chroma-settings-modal");
  chromaModal?.querySelector(".close-modal")?.addEventListener("click", closeChromaSettingsModal);
  chromaModal?.querySelector(".cancel-btn")?.addEventListener("click", closeChromaSettingsModal);
  document.getElementById("chroma-settings-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const host = (document.getElementById("chroma-host") as HTMLInputElement).value;
    const port = parseInt((document.getElementById("chroma-port") as HTMLInputElement).value) || 8000;
    const collection_name = (document.getElementById("chroma-collection") as HTMLInputElement).value;
    const enabled = (document.getElementById("chroma-enabled") as HTMLInputElement).checked;
    const data = { host, port, collection_name, enabled };
    const saved = enabled && !S.chromaEnabled
      ? await enableAndIndexChroma(data)
      : await saveChromaConfig(data);
    if (saved) closeChromaSettingsModal();
  });
  document.getElementById("chroma-enabled")?.addEventListener("change", updateChromaSaveButton);
  document.getElementById("reindex-chroma-btn")?.addEventListener("click", reindexChroma);
  document.getElementById("chroma-health-btn")?.addEventListener("click", chromaHealthCheck);
  // Initialize search mode button
  loadChromaConfig();
  // Search mode toggle
  document.getElementById("search-mode-btn")?.addEventListener("click", toggleSearchMode);

  // 详情操作按钮.
  //
  // - Web View button: toggles the SUBSCRIPTION's persistent webview mode
  //   (use_website) — whether content is fetched from the website vs RSS
  //   text. This is a persistent, backend setting; the active state mirrors
  //   the subscription's use_website value.
  // - Markdown button: within webview mode, switches the transient render
  //   between host Markdown and a media-blocked reader frame (per session).
  //   In text mode (use_website off) it is disabled — only text is shown.
  document.getElementById("webview-btn")?.addEventListener("click", async () => {
    const item = S.selectedItem;
    if (!item) return;
    const subId = item.subscription_id;
    const wasOn = S.subscriptions.find(s => s.id === subId)?.use_website ?? false;

    await toggleUseWebsite(subId);
    const sub = S.subscriptions.find(s => s.id === subId);
    updateToggleButtonStates();
    if (!sub) return;

    const turningOn = !wasOn && sub.use_website;
    const turningOff = wasOn && !sub.use_website;

    try {
      if (turningOn && item.link) {
        // Enable webview mode: lazily fetch the website's content so the
        // Markdown view reflects the actual article page rather than the
        // RSS snippet. Mirrors the translate path — fetch_website_markdown
        // persists the website markdown into content_md (and flips the
        // is_website_content flag).
        const md = await invoke<string>("fetch_website_markdown", {
          url: item.link,
          itemId: item.id,
        });
        item.content_md = md;
        item.is_website_content = true;
      } else if (turningOff) {
        // Disable webview mode: revert the markdown back to the RSS
        // content so we don't keep showing the previously cached website
        // page. The backend re-derives content_md from the raw RSS
        // `content` and clears is_website_content.
        const updated = await itemsApi.resetContentMd(item.id);
        item.content_md = updated.content_md;
        item.is_website_content = updated.is_website_content;
      }
    } catch (error) {
      console.error("Failed to update content source:", error);
    }

    renderItemDetail(item);
  });

  document.getElementById("markdown-btn")?.addEventListener("click", () => {
    const item = S.selectedItem;
    if (!item) return;
    const subId = item.subscription_id;
    const subscription = S.subscriptions.find(s => s.id === subId);
    if (!subscription?.use_website) return; // text mode: nothing to toggle
    const next = !(S.webviewPerSubscription.get(subId) ?? false);
    S.useWebView = next;
    S.webviewPerSubscription.set(subId, next);
    updateToggleButtonStates();
    renderItemDetail(item);
  });

  document.getElementById("mark-read-btn")?.addEventListener("click", () => {
    if (S.selectedItem) {
      markAsRead(S.selectedItem.id, !S.selectedItem.is_read);
    }
  });

  document.getElementById("favorite-btn")?.addEventListener("click", () => {
    if (S.selectedItem) {
      toggleFavorite(S.selectedItem.id);
    }
  });

  document.getElementById("read-later-btn")?.addEventListener("click", () => {
    if (S.selectedItem) {
      toggleReadLater(S.selectedItem.id);
    }
  });

  // AI 功能按钮。普通点击负责开始、取消或切换缓存；右键和长按强制重译。
  const translateBtn = document.getElementById("translate-btn");
  if (translateBtn) {
    let longPressTimer: number | null = null;
    let longPressTriggered = false;
    let suppressNextClick = false;

    const clearLongPress = () => {
      if (longPressTimer !== null) {
        window.clearTimeout(longPressTimer);
        longPressTimer = null;
      }
    };

    translateBtn.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      clearLongPress();
      longPressTriggered = false;
      longPressTimer = window.setTimeout(() => {
        longPressTimer = null;
        longPressTriggered = true;
        suppressNextClick = true;
        if (S.selectedItem) void handleTranslateAction(S.selectedItem, true);
      }, 600);
    });
    translateBtn.addEventListener("pointerup", () => {
      if (longPressTriggered) suppressNextClick = true;
      clearLongPress();
    });
    translateBtn.addEventListener("pointercancel", clearLongPress);
    translateBtn.addEventListener("pointerleave", clearLongPress);
    translateBtn.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      clearLongPress();
      if (S.selectedItem) void handleTranslateAction(S.selectedItem, true);
    });
    translateBtn.addEventListener("click", () => {
      if (suppressNextClick) {
        suppressNextClick = false;
        return;
      }
      if (S.selectedItem) void handleTranslateAction(S.selectedItem);
    });
  }

  // 测试 AI 连接按钮 - 测试连接并保存
  document.getElementById("test-ai-btn")?.addEventListener("click", async () => {
    const apiKey = (document.getElementById("ai-api-key") as HTMLInputElement).value.trim() || undefined;
    const baseUrl = (document.getElementById("ai-base-url") as HTMLInputElement).value;
    const model = (document.getElementById("ai-model") as HTMLInputElement).value;
    const maxCharsPerSegment = parseInt((document.getElementById("ai-max-chars") as HTMLInputElement).value) || undefined;

    // A blank key means "test the saved key"; the backend reports a clear
    // validation error if there is no saved key yet.
    const btn = document.getElementById("test-ai-btn") as HTMLButtonElement;
    const originalText = btn.textContent;
    btn.textContent = "Testing...";
    btn.disabled = true;

    try {
      // 测试连接（会同时保存配置）
      await invoke("set_ai_config", { apiKey, baseUrl: baseUrl || undefined, model: model || undefined, maxCharsPerSegment, skipTest: false });
      toastSuccess("API connection successful! Configuration saved.");
    } catch (error) {
      toastError(`Connection test failed: ${error}`);
    } finally {
      btn.textContent = originalText;
      btn.disabled = false;
    }
  });

  // AI 设置表单 - 直接保存（跳过测试）
  document.getElementById("ai-settings-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const apiKey = (document.getElementById("ai-api-key") as HTMLInputElement).value.trim() || undefined;
    const baseUrl = (document.getElementById("ai-base-url") as HTMLInputElement).value;
    const model = (document.getElementById("ai-model") as HTMLInputElement).value;
    const maxCharsPerSegment = parseInt((document.getElementById("ai-max-chars") as HTMLInputElement).value) || undefined;

    try {
      // 空 key 由后端解释为保留已保存的 key。
      // 直接保存，跳过连接测试
      await invoke("set_ai_config", { apiKey, baseUrl: baseUrl || undefined, model: model || undefined, maxCharsPerSegment, skipTest: true });
      closeAiSettingsModal();
      toastSuccess("AI configuration saved (not tested)");
    } catch (error) {
      toastError(`Failed to save AI configuration: ${error}`);
    }
  });

  // Modal 点击外部关闭
  document.getElementById("add-feed-modal")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) {
      closeAddFeedModal();
    }
  });

  document.getElementById("ai-settings-modal")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) {
      closeAiSettingsModal();
    }
  });

  document.getElementById("chroma-settings-modal")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) {
      closeChromaSettingsModal();
    }
  });

  // Cancel ignore timer for any user interaction (indicates engagement)
  cancelIgnoreTimer();

  // Scrolling the article body is engagement — cancel the quick-abandon
  // timer so a user actually reading a long article is never marked ignored.
  document.getElementById("detail-content")?.addEventListener(
    "scroll",
    () => cancelIgnoreTimer(),
    { passive: true },
  );

  // 初始化图片缩放功能
  initImageZoom();
}

// ==================== 图片缩放功能 ====================

/**
 * 初始化图片缩放功能
 */
function initImageZoom(): void {
  const dialog = document.createElement("dialog");
  dialog.className = "image-viewer";
  dialog.setAttribute("aria-label", "Image preview");
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "Close · Esc";
  const preview = document.createElement("img");
  preview.referrerPolicy = "no-referrer";
  dialog.append(close, preview);
  document.body.appendChild(dialog);
  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", () => preview.removeAttribute("src"));

  document.getElementById("detail-content")?.addEventListener("keydown", (event) => {
    const image = (event.target as Element).closest('img[role="button"]');
    if (image && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      image.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    }
  });

  // Delegation works after article selection and every streaming re-render.
  // Linked images keep their link action instead of opening two surfaces.
  document.getElementById("detail-content")?.addEventListener("click", (event) => {
    const image = (event.target as Element).closest("img");
    if (!image || image.closest("a") || !image.naturalWidth) return;
    event.preventDefault();
    cancelIgnoreTimer();
    preview.src = image.currentSrc || image.src;
    preview.alt = image.alt;
    dialog.showModal();
  });
}

window.addEventListener("DOMContentLoaded", init);

/** Apply a color theme by setting html[data-theme]. */
function applyTheme(theme: string): void {
  document.documentElement.dataset.theme = theme;
}
