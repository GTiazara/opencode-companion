import * as vscode from "vscode";

const maxOutputLength = 20000;

export function cleanTerminalOutput(value: string): string {
  return value
    .replace(/\x1B(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1B\\))/g, "")
    .replace(/\r/g, "");
}

export function captureNextTerminalOutput(
  terminal: vscode.Terminal,
  timeoutMs = 60000
): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let listener: vscode.Disposable | undefined;
    const finish = (error?: Error, output?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      listener?.dispose();
      if (error) reject(error);
      else resolve(output ?? "");
    };
    const timer = setTimeout(() => finish(new Error(vscode.l10n.t("Timed out waiting for terminal output."))), timeoutMs);
    listener = vscode.window.onDidStartTerminalShellExecution(event => {
      if (settled || event.terminal !== terminal) return;
      void (async () => {
        let output = "";
        for await (const chunk of event.execution.read()) {
          output = (output + cleanTerminalOutput(chunk)).slice(-maxOutputLength);
          if (output.length >= maxOutputLength) break;
        }
        finish(undefined, output.trim());
      })().catch(error => finish(error instanceof Error ? error : new Error(String(error))));
    });
  });
}
