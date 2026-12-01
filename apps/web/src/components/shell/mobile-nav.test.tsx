import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MobileNav } from "./mobile-nav";

describe("MobileNav", () => {
  it("renders the drawer at the document root and toggles it", () => {
    render(<MobileNav workspace={null} />);
    const drawer = document.getElementById("mobile-nav");
    expect(drawer?.parentElement).toBe(document.body);
    expect(drawer).toHaveAttribute("inert");

    fireEvent.click(screen.getByRole("button", { name: "Open navigation" }));
    expect(drawer).not.toHaveAttribute("inert");

    fireEvent.keyDown(document, { key: "Escape" });
    expect(drawer).toHaveAttribute("inert");
  });
});
