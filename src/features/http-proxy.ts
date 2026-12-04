import { invoke } from "@tauri-apps/api/core";
import { error as toastError, success as toastSuccess } from "../toast";

interface ProxyConfig {
  enabled: boolean;
  url: string;
  port: number | null;
}

export function wireProxySettings(): () => void {
  const dialog = document.querySelector<HTMLDialogElement>("#proxy-settings");
  const form = dialog?.querySelector<HTMLFormElement>("#proxy-form");
  if (!dialog || !form) return () => {};

  const enabled = form.querySelector<HTMLInputElement>("#proxy-enabled")!;
  const url = form.querySelector<HTMLInputElement>("#proxy-url")!;
  const port = form.querySelector<HTMLInputElement>("#proxy-port")!;
  const error = form.querySelector<HTMLElement>("#proxy-error")!;
  const save = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
  const cancel = form.querySelector<HTMLButtonElement>(".cancel-btn")!;
  let saved: ProxyConfig = { enabled: false, url: "", port: null };
  let opening = false;

  function syncFields() {
    url.disabled = port.disabled = !enabled.checked;
  }

  enabled.addEventListener("change", syncFields);
  cancel.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", (event) => {
    if (save.disabled) event.preventDefault();
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (save.disabled) return;
    const config: ProxyConfig = enabled.checked
      ? { enabled: true, url: url.value.trim(), port: port.value ? port.valueAsNumber : null }
      : { ...saved, enabled: false };
    save.disabled = cancel.disabled = true;
    error.hidden = true;
    try {
      await invoke("set_http_proxy_config", { config });
      dialog.close();
      toastSuccess("Proxy settings saved. Restart the app to apply them.");
    } catch (cause) {
      error.textContent = String(cause);
      error.hidden = false;
    } finally {
      save.disabled = cancel.disabled = false;
    }
  });

  return async () => {
    if (opening || dialog.open) return;
    opening = true;
    try {
      saved = await invoke<ProxyConfig>("get_http_proxy_config");
      enabled.checked = saved.enabled;
      url.value = saved.url;
      port.value = saved.port?.toString() ?? "";
      error.hidden = true;
      syncFields();
      dialog.showModal();
    } catch (cause) {
      toastError("Could not load proxy settings: " + cause);
    } finally {
      opening = false;
    }
  };
}
