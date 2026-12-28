import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AiProvidersInfo } from "../../src/lib/aiProvider";

const mockProvidersInfo: AiProvidersInfo = {
  default: "google",
  ask: true,
  providers: [
    {
      id: "google",
      label: "Google Gemini",
      configured: true,
      supportsImages: true,
      supportsWebSearch: true,
    },
    {
      id: "claude",
      label: "Anthropic Claude",
      configured: false,
      supportsImages: true,
      supportsWebSearch: false,
    },
    {
      id: "gemma",
      label: "Gemma local",
      configured: true,
      supportsImages: true,
      supportsWebSearch: false,
    },
  ],
};

vi.mock("../../src/lib/aiSuggest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/aiSuggest")>();
  return {
    ...actual,
    suggestWithAi: vi.fn(),
    suggestLocally: vi.fn(),
  };
});

import AiProviderPicker from "../../src/components/AiProviderPicker";
import AiProviderSelect from "../../src/components/AiProviderSelect";
import AiSuggestButton from "../../src/components/AiSuggestButton";
import {
  isAiEnabled,
  isAiAutoOff,
  providerNeedsInternet,
  providerUnavailableReason,
  getSelectedAiProvider,
  setAiEnabled,
} from "../../src/lib/aiProvider";
import { suggestLocally, suggestWithAi } from "../../src/lib/aiSuggest";

describe("AI controls", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => mockProvidersInfo,
      })
    );
  });

  it("computes AI provider availability and offline requirements", () => {
    setAiEnabled(false);
    expect(isAiEnabled()).toBe(false);

    setAiEnabled(false, true);
    expect(isAiEnabled()).toBe(false);
    expect(isAiAutoOff()).toBe(true);

    setAiEnabled(true);
    expect(isAiAutoOff()).toBe(false);
    expect(providerNeedsInternet("gemma")).toBe(false);
    expect(providerNeedsInternet("google")).toBe(true);
    expect(providerNeedsInternet("google-account")).toBe(true);

    expect(providerUnavailableReason({
      id: "gemma",
      label: "Gemma",
      configured: false,
      supportsImages: true,
      supportsWebSearch: false,
    })).toMatch(/no está en marcha|ningún modelo/i);
  });

  describe("AiProviderSelect", () => {
    it("loads providers, marks unconfigured options, and updates selected provider on change", async () => {
      const user = userEvent.setup();
      render(<AiProviderSelect />);

      const select = await screen.findByRole("combobox");
      expect(select).toHaveValue("google");

      const claudeOption = screen.getByRole("option", { name: /Claude \(sin clave\)/i });
      expect(claudeOption).toBeInTheDocument();

      await user.selectOptions(select, "gemma");
      expect(select).toHaveValue("gemma");
      expect(getSelectedAiProvider()).toBe("gemma");
    });
  });

  describe("AiProviderPicker", () => {
    it("opens once per session, disables unconfigured providers, and saves the chosen provider", async () => {
      const user = userEvent.setup();
      render(<AiProviderPicker />);

      const dialog = await screen.findByRole("dialog", {
        name: /¿Qué IA quieres usar\?/i,
      });
      expect(dialog).toBeInTheDocument();

      const claudeRadio = screen.getByRole("radio", { name: /Claude/i });
      expect(claudeRadio).toBeDisabled();

      const localRadio = screen.getByRole("radio", { name: /IA local/i });
      expect(localRadio).toBeEnabled();
      await user.click(localRadio);
      expect(localRadio).toBeChecked();

      const confirmBtn = screen.getByRole("button", { name: "Usar IA local" });
      await user.click(confirmBtn);

      expect(getSelectedAiProvider()).toBe("gemma");
      expect(sessionStorage.getItem("mrsheets:aiProviderChosen")).toBe("1");
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("stays closed if a provider was already chosen in this browser session", async () => {
      sessionStorage.setItem("mrsheets:aiProviderChosen", "1");
      render(<AiProviderPicker />);

      await waitFor(() => {
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      });
    });
  });

  describe("AiSuggestButton", () => {
    it("calls suggestWithAi when AI is enabled and passes result to onResult", async () => {
      const user = userEvent.setup();
      setAiEnabled(true);
      vi.mocked(suggestWithAi).mockResolvedValueOnce("Cien años de soledad");

      const onResult = vi.fn();
      const getInput = vi.fn().mockResolvedValue({
        fields: { Autor: "Gabriel García Márquez" },
        current: "",
      });

      render(
        <AiSuggestButton
          target="name"
          getInput={getInput}
          onResult={onResult}
        />
      );

      const btn = screen.getByRole("button", { name: "Proponer nombre con IA" });
      await user.click(btn);

      await waitFor(() => {
        expect(suggestWithAi).toHaveBeenCalledWith("name", {
          fields: { Autor: "Gabriel García Márquez" },
          current: "",
        });
        expect(onResult).toHaveBeenCalledWith("Cien años de soledad");
      });
    });

    it("falls back to suggestLocally when AI is disabled and shows dismissible alert on error", async () => {
      const user = userEvent.setup();
      setAiEnabled(false);
      vi.mocked(suggestLocally).mockRejectedValueOnce(
        new Error("Hace falta la foto del producto.")
      );

      render(
        <AiSuggestButton
          target="color"
          getInput={async () => ({ fields: {}, current: "" })}
          onResult={vi.fn()}
        />
      );

      const btn = screen.getByRole("button", {
        name: "Sugerir el color con la foto (sin IA)",
      });
      await user.click(btn);

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Hace falta la foto del producto.");

      await user.click(alert);
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
  });
});
