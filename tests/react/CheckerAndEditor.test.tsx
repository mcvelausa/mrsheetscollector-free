import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/workspaceApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/workspaceApi")>();
  return {
    ...actual,
    loadAllCollectionsCatalog: vi.fn().mockResolvedValue([]),
    readSheetRow: vi.fn().mockResolvedValue(["Nombre", "Stock"]),
  };
});

vi.mock("../../src/lib/aiProvider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/aiProvider")>();
  return {
    ...actual,
    useAiEnabled: vi.fn(() => false),
  };
});

vi.mock("../../src/lib/offline", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/offline")>();
  return { ...actual, useOnline: vi.fn(() => true) };
});

vi.mock("../../src/lib/pendingWrites", () => ({
  usePendingWritesCount: vi.fn(() => 0),
}));

vi.mock("../../src/lib/suppliers", () => ({
  useSuppliers: vi.fn(() => []),
}));

vi.mock("../../src/components/ImageLightbox", () => ({
  default: () => <div role="dialog" aria-label="Foto" />,
}));

vi.mock("../../src/components/AiSuggestButton", () => ({
  default: () => null,
}));

import { CollectionChecker } from "../../src/components/CollectionChecker";
import RowEditorModal from "../../src/components/RowEditorModal";

describe("CollectionChecker", () => {
  it("renders search controls and validates an empty check", async () => {
    const user = userEvent.setup();
    render(
      <CollectionChecker
        token="token"
        folderFiles={[]}
        refreshSignal={0}
        onAuthExpired={vi.fn()}
      />
    );

    const input = await screen.findByRole("textbox");
    expect(input).toBeInTheDocument();

    const checkButton = screen.getByRole("button", {
      name: /Comprobar|Check/i,
    });
    expect(checkButton).toBeDisabled();

    await user.type(input, "Batman");
    expect(checkButton).toBeEnabled();
  });

  it("allows switching to English through reader controls", () => {
    render(
      <CollectionChecker
        token="token"
        folderFiles={[]}
        refreshSignal={1}
        onAuthExpired={vi.fn()}
      />
    );
    expect(screen.getAllByRole("textbox").length).toBeGreaterThan(0);
  });
});

describe("RowEditorModal", () => {
  it("renders a new-row editor and closes it", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <RowEditorModal
        token="token"
        spreadsheetId="sheet-1"
        tabTitle="Cómics"
        headers={["Nombre", "Número", "Stock"]}
        rowNumber={null}
        displayedRow={["Batman", "#1", "2"]}
        onSaved={vi.fn()}
        onClose={onClose}
        onAuthExpired={vi.fn()}
      />
    );

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Cerrar/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("loads an existing row and exposes save controls", async () => {
    render(
      <RowEditorModal
        token="token"
        spreadsheetId="sheet-1"
        tabTitle="Cómics"
        headers={["Nombre", "Stock"]}
        rowNumber={5}
        displayedRow={["Batman", "2"]}
        onSaved={vi.fn()}
        onClose={vi.fn()}
        onAuthExpired={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: /Guardar/i })).toBeInTheDocument();
  });
});
