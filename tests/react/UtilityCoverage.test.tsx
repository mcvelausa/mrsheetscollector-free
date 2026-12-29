import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  barcodesFromText,
  comparableValue,
  eanChecksumOk,
  issnFrom977,
} from "../../shared/barcodeText";
import {
  buildImageFormula,
  cellUrl,
  driveFileId,
  driveImageUrl,
  imageSrc,
  isImageFormula,
  isSafeImageFormula,
  safeExternalHref,
  sanitizeSheetCell,
} from "../../src/lib/driveImage";
import { useHoverZoom } from "../../src/lib/useHoverZoom";

describe("barcode text parsing", () => {
  it("recognizes all barcode kinds, add-on lengths, valid checksums and duplicate text", () => {
    const results = barcodesFromText([
      "ISBN 978-0-306-40615-7",
      "UPC 0 36000 29145 2",
      "ISSN 977123456700305",
      "ISSN with five digit add-on 977123456701012345",
      "duplicate 9780306406157",
      "bad check 9780306406158",
      "not a barcode 12345678901",
    ]);

    expect(results.map(({ code, kind, issue }) => ({ code, kind, issue }))).toEqual([
      { code: "9780306406157", kind: "isbn", issue: undefined },
      { code: "036000291452", kind: "ean", issue: undefined },
      { code: "9771234567003", kind: "issn", issue: "05" },
      { code: "9771234567010", kind: "issn", issue: "12345" },
    ]);
    expect(issnFrom977("9770000040000")).toBe("0000-040X");
    expect(eanChecksumOk("9780306406157")).toBe(true);
    expect(eanChecksumOk("9780306406158")).toBe(false);
  });

  it("extracts comparable values from localized labels and rejects missing or zero prices", () => {
    expect(comparableValue("COMPARABLE VALUE $11.5")).toBe("11.50");
    expect(comparableValue("Compare at: EUR 1299,99")).toBe("1299.99");
    expect(comparableValue("Comparable value 0")).toBe("");
    expect(comparableValue("Unrelated $9.99")).toBe("");
    expect(comparableValue("Comparable value " + "x".repeat(5000))).toBe("");
  });
});

describe("image and sheet-cell helpers", () => {
  it("accepts only safe URLs and image formulas and sanitizes formula-like values", () => {
    expect(safeExternalHref(" https://example.com/photo ")).toBe("https://example.com/photo");
    expect(safeExternalHref("http://example.com")).toBe("http://example.com");
    expect(safeExternalHref("javascript:alert(1)")).toBe("");
    expect(safeExternalHref("https://user:pass@example.com")).toBe("");
    expect(safeExternalHref("https://example.com/a b")).toBe("");
    expect(isSafeImageFormula('=IMAGE("https://example.com/photo", 2)')).toBe(true);
    expect(isSafeImageFormula('=IMAGE("http://example.com/photo")')).toBe(false);
    expect(buildImageFormula("https://example.com/photo")).toBe('=IMAGE("https://example.com/photo")');
    expect(buildImageFormula('https://example.com/"bad')).toBe("");
    expect(sanitizeSheetCell(12)).toBe(12);
    expect(sanitizeSheetCell(Number.POSITIVE_INFINITY)).toBe("");
    expect(sanitizeSheetCell('=1+1')).toBe("'=1+1");
    expect(sanitizeSheetCell("'=literal")).toBe("'=literal");
    expect(sanitizeSheetCell('=IMAGE("https://example.com/photo")')).toBe(
      '=IMAGE("https://example.com/photo")'
    );
    expect(sanitizeSheetCell("\u0001cell")).toBe("'\u0001cell");
  });

  it("extracts Drive IDs and formats direct image URLs", () => {
    expect(driveFileId("https://drive.google.com/file/d/file-1/view")).toBe("file-1");
    expect(driveFileId("https://drive.google.com/uc?id=file_2")).toBe("file_2");
    expect(driveFileId("https://lh3.googleusercontent.com/d/file-3")).toBe("file-3");
    expect(driveFileId("https://example.com/photo")).toBeNull();
    expect(driveImageUrl("file-1")).toBe("https://lh3.googleusercontent.com/d/file-1");
    expect(driveImageUrl("file-1", 200)).toBe("https://lh3.googleusercontent.com/d/file-1=w200");
    expect(imageSrc("https://drive.google.com/file/d/file-1/view")).toBe(
      "https://lh3.googleusercontent.com/d/file-1=w400"
    );
    expect(imageSrc("https://example.com/photo")).toBe("https://example.com/photo");
    expect(cellUrl('=IMAGE("https://example.com/photo")')).toBe("https://example.com/photo");
    expect(cellUrl(" https://example.com/photo ")).toBe("https://example.com/photo");
    expect(isImageFormula(' =IMAGE("anything")')).toBe(true);
    expect(isImageFormula("photo")).toBe(false);
  });
});

describe("hover zoom interaction", () => {
  it("zooms only for mouse input, clamps the cursor, steps on click and resets on leave", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useHoverZoom(true));
    const image = document.createElement("img");
    Object.defineProperties(image, {
      offsetWidth: { value: 100 },
      offsetHeight: { value: 80 },
    });
    const pointer = (pointerType: string, offsetX: number, offsetY: number) => ({
      pointerType,
      currentTarget: image,
      nativeEvent: { offsetX, offsetY },
    }) as Parameters<typeof result.current.onPointerMove>[0];

    act(() => result.current.onPointerMove(pointer("touch", 50, 40)));
    expect(result.current.style?.cursor).toBe("zoom-in");
    act(() => result.current.onPointerMove(pointer("mouse", 150, -10)));
    expect(result.current.style?.transform).toBe("scale(2.5)");
    expect(result.current.style?.transformOrigin).toBe("100px 0px");

    const click = {
      detail: 1,
      stopPropagation: vi.fn(),
    } as unknown as Parameters<typeof result.current.onClick>[0];
    act(() => result.current.onDoubleClick({
      stopPropagation: vi.fn(),
      preventDefault: vi.fn(),
    } as unknown as Parameters<typeof result.current.onDoubleClick>[0]));
    expect(result.current.style?.transform).toBe("scale(4)");
    act(() => result.current.onClick(click));
    act(() => vi.advanceTimersByTime(220));
    expect(result.current.style?.transform).toBe("scale(2.5)");
    expect(click.stopPropagation).toHaveBeenCalledOnce();

    act(() => result.current.onDoubleClick({
      stopPropagation: vi.fn(),
      preventDefault: vi.fn(),
    } as unknown as Parameters<typeof result.current.onDoubleClick>[0]));
    expect(result.current.style?.transform).toBe("scale(4)");
    act(() => result.current.onPointerLeave());
    expect(result.current.style?.transform).toBeUndefined();
    vi.useRealTimers();
  });

  it("caps repeated zoom and safely ignores clicks when disabled or not positioned", () => {
    const { result, rerender } = renderHook(({ enabled }) => useHoverZoom(enabled), {
      initialProps: { enabled: false },
    });
    const image = document.createElement("img");
    Object.defineProperties(image, {
      offsetWidth: { value: 50 },
      offsetHeight: { value: 50 },
    });
    const pointer = {
      pointerType: "mouse",
      currentTarget: image,
      nativeEvent: { offsetX: 10, offsetY: 10 },
    } as Parameters<typeof result.current.onPointerMove>[0];
    const click = {
      detail: 2,
      stopPropagation: vi.fn(),
    } as unknown as Parameters<typeof result.current.onClick>[0];
    act(() => {
      result.current.onPointerMove(pointer);
      result.current.onClick(click);
      result.current.onDoubleClick({
        stopPropagation: vi.fn(),
        preventDefault: vi.fn(),
      } as unknown as Parameters<typeof result.current.onDoubleClick>[0]);
    });
    expect(result.current.style).toBeUndefined();
    expect(click.stopPropagation).toHaveBeenCalledOnce();

    rerender({ enabled: true });
    act(() => result.current.onPointerMove(pointer));
    act(() => {
      for (let i = 0; i < 6; i++) {
        result.current.onDoubleClick({ stopPropagation: vi.fn(), preventDefault: vi.fn() } as never);
      }
    });
    expect(result.current.style?.transform).toBe("scale(8)");
    expect(result.current.style?.cursor).toBe("zoom-out");
  });
});
