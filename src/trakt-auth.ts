import { Modal, App, Notice } from "obsidian";
import {
  requestDeviceCode,
  pollDeviceToken,
  refreshAccessToken,
  TraktApiError,
  TraktOAuthError,
  TraktRefreshRejectedError,
} from "./trakt-api";
import type { TraktrSettings } from "./settings";
import { getTranslator } from "./i18n";

function oauthErrorDescription(
  error: unknown,
  t: ReturnType<typeof getTranslator>,
): string {
  if (error instanceof TraktOAuthError) return t(`auth.error.${error.reason}`);
  if (error instanceof TraktApiError && error.statusCode > 0) {
    return t("auth.error.httpStatus", { status: error.statusCode });
  }
  return t("auth.error.requestFailed");
}

/**
 * Modal that displays the device auth flow UI.
 * Shows the verification URL, user code, and polls for authorization.
 */
export class AuthModal extends Modal {
  private cancelled = false;
  private pollTimer: number | null = null;
  private countdownInterval: number | null = null;
  private settings: TraktrSettings;
  private onSuccess: () => Promise<void>;

  constructor(
    app: App,
    settings: TraktrSettings,
    onSuccess: () => Promise<void>,
    private onClosed: () => void,
  ) {
    super(app);
    this.settings = settings;
    this.onSuccess = onSuccess;
  }

  async onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("traktr-auth-modal");
    const t = getTranslator(this.settings.uiLanguage);
    const clientId = this.settings.clientId;

    contentEl.createEl("h2", { text: t("authModal.title") });

    const statusEl = contentEl.createEl("p", {
      text: t("authModal.requestingCode"),
      cls: "traktr-auth-status",
    });

    try {
      const deviceCode = await requestDeviceCode(clientId);

      if (this.cancelled) return;
      if (clientId !== this.settings.clientId) {
        statusEl.setText(t("authModal.clientChanged"));
        return;
      }

      // Show instructions
      statusEl.setText(t("authModal.openLink"));

      const linkEl = contentEl.createEl("p");
      linkEl.createEl("a", {
        text: deviceCode.verification_url,
        href: deviceCode.verification_url,
      });

      const codeContainer = contentEl.createEl("div", {
        cls: "traktr-auth-code-container",
      });
      const codeEl = codeContainer.createEl("code", {
        text: deviceCode.user_code,
        cls: "traktr-auth-code",
      });
      codeEl.addEventListener("click", () => {
        void navigator.clipboard.writeText(deviceCode.user_code);
        new Notice(t("authModal.codeCopied"));
      });
      codeContainer.createEl("small", {
        text: t("authModal.copyHint"),
        cls: "traktr-auth-copy-hint",
      });

      const countdownEl = contentEl.createEl("p", {
        cls: "traktr-auth-countdown",
      });

      const cancelBtn = contentEl.createEl("button", {
        text: t("authModal.cancel"),
      });
      cancelBtn.addEventListener("click", () => this.close());

      const expiresAt = Date.now() + deviceCode.expires_in * 1000;
      const stop = (message: string) => {
        this.clearPolling();
        this.clearCountdown();
        statusEl.setText(message);
      };
      const showCountdown = () => {
        const remainingMs = expiresAt - Date.now();
        if (remainingMs <= 0) {
          stop(t("authModal.codeExpired"));
          return;
        }
        countdownEl.setText(t("authModal.codeExpiresIn", {
          n: Math.ceil(remainingMs / 1000),
        }));
      };
      this.countdownInterval = window.setInterval(showCountdown, 1000);
      showCountdown();

      // Wait for each response before scheduling another poll. Trakt consumes
      // the device code on success and asks clients to slow down on 429.
      let pollIntervalMs = (deviceCode.interval || 5) * 1000;
      const poll = async () => {
        if (Date.now() >= expiresAt) {
          stop(t("authModal.codeExpired"));
          return;
        }
        if (clientId !== this.settings.clientId) {
          stop(t("authModal.clientChanged"));
          return;
        }

        try {
          const token = await pollDeviceToken(deviceCode.device_code, clientId);
          if (this.cancelled) return;
          if (clientId !== this.settings.clientId) {
            stop(t("authModal.clientChanged"));
            return;
          }
          if (token) {
            this.clearPolling();
            this.clearCountdown();
            this.settings.accessToken = token.access_token;
            this.settings.refreshToken = token.refresh_token;
            this.settings.tokenExpiresAt =
              (token.created_at + token.expires_in) * 1000;

            try {
              await this.onSuccess();
            } catch {
              if (!this.cancelled) stop(t("authModal.saveFailed"));
              return;
            }
            if (this.cancelled) return;
            new Notice(t("authModal.success"));
            this.close();
            return;
          }
        } catch (e) {
          if (this.cancelled) return;
          if (!(e instanceof TraktApiError && e.isRetryable)) {
            stop(t("authModal.errorPrefix", {
              msg: oauthErrorDescription(e, t),
            }));
            return;
          }
          if (e.statusCode === 429) pollIntervalMs += 5000;
        }

        schedulePoll();
      };
      const schedulePoll = () => {
        if (Date.now() + pollIntervalMs < expiresAt) {
          this.pollTimer = window.setTimeout(() => { void poll(); }, pollIntervalMs);
        }
      };
      schedulePoll();
    } catch (e) {
      if (this.cancelled) return;
      statusEl.setText(
        t("authModal.failedStart", {
          msg: oauthErrorDescription(e, t),
        }),
      );
    }
  }

  private clearPolling() {
    if (this.pollTimer !== null) {
      window.clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private clearCountdown() {
    if (this.countdownInterval !== null) {
      window.clearInterval(this.countdownInterval);
      this.countdownInterval = null;
    }
  }

  onClose() {
    this.cancelled = true;
    this.clearPolling();
    this.clearCountdown();
    this.contentEl.empty();
    this.onClosed();
  }
}

/**
 * Ensures the access token is still valid.
 * Refreshes it if expired or within a 1-hour buffer.
 * Failed refreshes leave credentials available for retry or reauthorization.
 */
export async function ensureValidToken(
  settings: TraktrSettings,
  saveSettings: () => Promise<void>,
): Promise<void> {
  const t = getTranslator(settings.uiLanguage);
  if (!settings.accessToken || !settings.refreshToken) {
    throw new Error(t("auth.error.notConnected"));
  }

  const bufferMs = 60 * 60 * 1000; // 1 hour
  const hasFreshToken = () =>
    !!settings.accessToken && !!settings.refreshToken &&
    Date.now() < settings.tokenExpiresAt - bufferMs;
  if (hasFreshToken()) {
    return; // Token is still valid
  }

  const { clientId, refreshToken } = settings;
  const connectionChanged = () =>
    clientId !== settings.clientId || refreshToken !== settings.refreshToken;

  const token = await refreshAccessToken(refreshToken, clientId).catch((e: unknown) => {
    if (connectionChanged()) {
      if (hasFreshToken()) return;
      throw new Error(t("auth.error.sessionChanged"));
    }
    if (e instanceof TraktRefreshRejectedError) {
      // Preserve synced credentials. Another device may already have rotated
      // this single-use token, and clearing it here could overwrite its update.
      throw new Error(t("auth.error.sessionExpired"));
    }
    throw new Error(t("auth.error.refreshFailed", {
      msg: oauthErrorDescription(e, t),
    }));
  });
  if (!token) return;
  if (connectionChanged()) {
    // A reconnect, disconnect, or synced settings update won the race.
    if (hasFreshToken()) return;
    throw new Error(t("auth.error.sessionChanged"));
  }
  settings.accessToken = token.access_token;
  settings.refreshToken = token.refresh_token;
  settings.tokenExpiresAt = (token.created_at + token.expires_in) * 1000;
  await saveSettings();
}
