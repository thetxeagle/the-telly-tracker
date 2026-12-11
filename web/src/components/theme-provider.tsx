import { useLayoutEffect, type ReactNode } from "react"

type ThemeProviderProps = {
  children: ReactNode
  storageKey?: string
}

export function ThemeProvider({ children, storageKey = "theme" }: ThemeProviderProps) {
  useLayoutEffect(() => {
    const root = document.documentElement
    root.classList.remove("light")
    root.classList.add("dark")

    if (localStorage.getItem(storageKey) !== "dark") {
      localStorage.setItem(storageKey, "dark")
    }
  }, [storageKey])

  return children
}
