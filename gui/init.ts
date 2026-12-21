import plugin from "@opencode/plugin";
import ui from "@opencode/ui";

interface AuthStatus {
  provider: "jev" | "gemini" | null;
  connection: string;
  failure?: string;
  env: boolean;
  stored: boolean;
  jev: { env: boolean; stored: boolean };
  gemini: { env: boolean; stored: boolean };
}

const PROVIDERS = [
  { id: "jev", label: "Jev (TypeSafe)" },
  { id: "gemini", label: "Gemini Decisions" },
] as const;

type ProviderID = (typeof PROVIDERS)[number]["id"];

function credentialLabel(status: { env: boolean; stored: boolean }): string {
  if (status.env) return "environment key";
  if (status.stored) return "stored key";
  return "no key";
}

export default plugin.defineWindow((ctx: any) => {
  const Server = ctx.GetService("Server");
  const Dialog = ctx.GetService("Dialog");
  const Toast = ctx.GetService("Toast");
  const changed = ctx.CreateSignal();
  const key = ctx.CreateEditor("");
  let provider: ProviderID = "jev";
  let status: AuthStatus | null = null;
  let busy = false;
  let notice = "";

  const call = async (method: string, input: Record<string, unknown> = {}) => {
    const response = await Server.RpcAsync("fast-context", method, input);
    if (!response.ok) {
      notice = response.error ?? `Fast Context is unavailable (HTTP ${response.status}).`;
      return undefined;
    }
    return response.json;
  };

  const refresh = async () => {
    const next = await call("status");
    if (next) status = next as AuthStatus;
    if (status?.provider) provider = status.provider;
    changed.Fire();
  };

  const activate = async () => {
    if (busy) return;
    busy = true;
    notice = "";
    changed.Fire();
    const result = await call("selectProvider", { provider });
    busy = false;
    if (result?.ok) Toast.Success("Fast Context", `${provider} is active.`);
    else if (result?.error) notice = result.error;
    await refresh();
  };

  const save = async () => {
    if (busy) return;
    const value = key.Text().trim();
    if (!value) {
      notice = "Enter an API key first.";
      changed.Fire();
      return;
    }
    busy = true;
    notice = "";
    changed.Fire();
    const result = await call("submitKey", { provider, key: value });
    busy = false;
    if (result?.ok) {
      key.SetText("");
      Toast.Success("Fast Context", `${provider} key saved.`);
      await activate();
      return;
    }
    if (result?.error) notice = result.error;
    changed.Fire();
  };

  ctx.AddDialog({
    id: "auth",
    title: "Fast Context",
    size: "normal",
    render: (view: any) =>
      view.Memo("auth", `${changed.Version()}`, () => {
        const rows: any[] = [
          ui.text("Decision provider", { weight: "semibold" }),
          ui.row({ gap: 8 }, PROVIDERS.map((candidate) =>
            ui.button({
              key: candidate.id,
              text: candidate.label,
              variant: provider === candidate.id ? "primary" : "outline",
              size: "small",
              onPress: view.Handler(() => {
                provider = candidate.id;
                notice = "";
                changed.Fire();
              }),
            }))),
        ];
        if (status) {
          rows.push(ui.text(
            `Active: ${status.provider ?? "none"} · ${status.connection}${status.failure ? ` (${status.failure})` : ""}`,
            { color: "text-weak" },
          ));
          rows.push(ui.text(
            PROVIDERS.map((candidate) => `${candidate.id}: ${credentialLabel(status[candidate.id])}`).join("  ·  "),
            { color: "text-weak", size: 12 },
          ));
        } else {
          rows.push(ui.text("Status unavailable.", { color: "text-weak" }));
        }
        rows.push(ui.field({
          editor: key,
          secure: true,
          placeholder: `${provider} API key`,
          onSubmit: view.Handler(() => { void save(); }),
        }));
        if (notice) rows.push(ui.text(notice, { color: "status-danger" }));
        rows.push(ui.row({ gap: 8 }, [
          ui.button({
            text: busy ? "Working…" : "Use provider",
            variant: "neutral",
            disabled: busy,
            onPress: view.Handler(() => { void activate(); }),
          }),
          ui.button({
            text: busy ? "Working…" : "Save key",
            variant: "submit",
            disabled: busy,
            onPress: view.Handler(() => { void save(); }),
          }),
          ui.button({
            text: "Close",
            variant: "ghost",
            onPress: view.Handler(() => Dialog.Close()),
          }),
        ]));
        return ui.col({ gap: 12, pad: 4, w: "full" }, rows);
      }),
    onDismiss: () => { notice = ""; },
  });

  ctx.AddCommand({
    id: "auth",
    title: "Fast Context: providers and keys",
    description: "Choose Jev or Gemini and manage its stored credential",
    group: "Fast Context",
    slash: { name: "fast-context", arguments: true },
    run: async () => {
      notice = "";
      Dialog.Open("auth");
      await refresh();
    },
  });
});
