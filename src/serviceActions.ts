import * as vscode from "vscode";

export type ServiceActions = {
  install: () => Promise<void> | void;
  diagnostics: () => Promise<void> | void;
};

export async function confirmServiceStop(endpoint: string): Promise<boolean> {
  const label = vscode.l10n.t("Stop service");
  return await vscode.window.showWarningMessage(
    vscode.l10n.t("Stop the OpenCode service at {0}? This will interrupt active conversations.", endpoint),
    { modal: true },
    label
  ) === label;
}
