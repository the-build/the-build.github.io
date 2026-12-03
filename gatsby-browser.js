const MERMAID_SRC = "https://cdn.jsdelivr.net/npm/mermaid@10.9.1/dist/mermaid.min.js"

const loadMermaid = () =>
  window.mermaid
    ? Promise.resolve(window.mermaid)
    : new Promise((resolve, reject) => {
        const s = document.createElement("script")
        s.src = MERMAID_SRC
        s.onload = () => {
          window.mermaid.initialize({ startOnLoad: false, theme: "neutral" })
          resolve(window.mermaid)
        }
        s.onerror = reject
        document.head.appendChild(s)
      })

export const onRouteUpdate = () => {
  const blocks = document.querySelectorAll("code.language-mermaid")
  if (!blocks.length) return
  loadMermaid().then(mermaid => {
    const nodes = []
    blocks.forEach(code => {
      const div = document.createElement("div")
      div.className = "mermaid"
      div.textContent = code.textContent
      ;(code.closest("pre") || code).replaceWith(div)
      nodes.push(div)
    })
    mermaid.run({ nodes })
  })
}
