import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ConfirmSyncModal } from "../../src/components/ConfirmSyncModal";

describe("ConfirmSyncModal", () => {
  it("renders folder summary, category row counts, and photo upload details", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const onCancel = vi.fn();

    render(
      <ConfirmSyncModal
        folderName="Mi Colección"
        categoryCounts={[
          { categoria: "Libros", tabName: "Novelas", count: 1 },
          { categoria: "Videojuegos", count: 3 },
        ]}
        totalItems={4}
        photoFilesToUploadCount={2}
        useImageFormula={true}
        isSyncing={false}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    );

    const dialog = screen.getByRole("dialog", {
      name: /Confirmar guardado en Mi Colección/i,
    });
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveTextContent(/Se van a guardar 4 productos/i);
    expect(dialog).toHaveTextContent("Novelas");
    expect(dialog).toHaveTextContent("+1 fila");
    expect(dialog).toHaveTextContent("+3 filas");
    expect(dialog).toHaveTextContent(/vista previa en miniatura/i);
    expect(dialog).toHaveTextContent("Mi Colección / Fotos");

    await user.click(screen.getByRole("button", { name: /Confirmar y guardar/i }));
    expect(onConfirm).toHaveBeenCalledTimes(1);

    const cancelButtons = screen.getAllByRole("button", { name: "Cancelar" });
    await user.click(cancelButtons[0]);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("renders targetSheetName mode and hides photo notice when photoFilesToUploadCount is 0", () => {
    render(
      <ConfirmSyncModal
        folderName="Mi Colección"
        targetSheetName="Inventario General"
        categoryCounts={[{ categoria: "Libros", count: 1 }]}
        totalItems={1}
        photoFilesToUploadCount={0}
        useImageFormula={false}
        isSyncing={false}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent(
      /Se va a guardar 1 producto en el Sheet Inventario General/i
    );
    expect(dialog).not.toHaveTextContent(/Fotos/);
  });

  it("disables buttons and displays 'Guardando...' while syncing", () => {
    render(
      <ConfirmSyncModal
        folderName="Mi Colección"
        categoryCounts={[{ categoria: "Libros", count: 2 }]}
        totalItems={2}
        photoFilesToUploadCount={0}
        useImageFormula={true}
        isSyncing={true}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    const confirmBtn = screen.getByRole("button", { name: /Guardando\.\.\./i });
    expect(confirmBtn).toBeDisabled();

    for (const btn of screen.getAllByRole("button", { name: "Cancelar" })) {
      expect(btn).toBeDisabled();
    }
  });
});
