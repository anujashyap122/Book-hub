const bookContainer = document.querySelector(".search");
const searchBooks = document.getElementById("search-box");
let apiQueue = Promise.resolve();
let lastApiRequest = 0;
let googleBooksBlockedUntil = 0;
const booksByCardId = new Map();
let nextBookCardId = 0;
const readerLinkCache = new Map();

const queuedFetch = (url) => {
  const request = apiQueue.then(async () => {
    const wait = Math.max(0, 100 - (Date.now() - lastApiRequest));
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    lastApiRequest = Date.now();
    return fetch(url, { headers: { Accept: "application/json" } });
  });
  apiQueue = request.catch(() => {});
  return request;
};

const buildArchiveQuery = (rawQuery, ignorePrefix = false) => {
  const trimmed = String(rawQuery || "").trim();
  const baseFilter = 'mediatype:texts AND NOT access-restricted-item:true AND NOT collection:inlibrary AND NOT collection:printdisabled AND format:"Text PDF"';
  if (!trimmed) return baseFilter;

  const sanitize = (val) => val.replace(/[()"]/g, " ").trim();
  if (!ignorePrefix && trimmed.toLowerCase().startsWith("subject:")) {
    const term = sanitize(trimmed.slice(8));
    return `${baseFilter} AND subject:(${term})`;
  }
  if (!ignorePrefix && trimmed.toLowerCase().startsWith("inauthor:")) {
    const term = sanitize(trimmed.slice(9));
    return `${baseFilter} AND creator:(${term})`;
  }
  const term = sanitize(trimmed.replace(/^(subject|inauthor):/i, ""));
  return `${baseFilter} AND (${term})`;
};

const fetchArchiveBooks = async (archiveQuery, startIndex, maxResults) => {
  const page = Math.floor(startIndex / maxResults) + 1;
  const searchUrl = new URL("https://archive.org/advancedsearch.php");
  searchUrl.searchParams.set("q", archiveQuery);
  searchUrl.searchParams.append("fl[]", "identifier");
  searchUrl.searchParams.append("fl[]", "title");
  searchUrl.searchParams.append("fl[]", "creator");
  searchUrl.searchParams.append("fl[]", "subject");
  searchUrl.searchParams.append("sort[]", "downloads desc");
  searchUrl.searchParams.set("rows", String(maxResults));
  searchUrl.searchParams.set("page", String(page));
  searchUrl.searchParams.set("output", "json");

  const response = await queuedFetch(searchUrl.toString());
  if (!response.ok) throw new Error(`Book service unavailable (${response.status}).`);
  const data = await response.json();
  const docs = data.response?.docs || [];
  return {
    totalItems: data.response?.numFound || 0,
    items: docs.map((doc) => ({
      id: doc.identifier,
      volumeInfo: {
        title: doc.title || doc.identifier,
        authors: Array.isArray(doc.creator) ? doc.creator : doc.creator ? [doc.creator] : ["Unknown Author"],
        categories: Array.isArray(doc.subject) ? doc.subject.slice(0, 1) : doc.subject ? [doc.subject] : ["Books"],
        ia: doc.identifier,
        imageLinks: { thumbnail: `https://archive.org/services/img/${encodeURIComponent(doc.identifier)}` },
      },
    })),
  };
};

// Fetch 100% free, unrestricted, full-text readable books from Archive.org
const getBooks = async (query, startIndex = 0, maxResults = 6) => {
  let result = await fetchArchiveBooks(buildArchiveQuery(query, false), startIndex, maxResults);
  if (result.items.length === 0 && /^(subject|inauthor):/i.test(query.trim())) {
    result = await fetchArchiveBooks(buildArchiveQuery(query, true), startIndex, maxResults);
  }
  return result;
};

const extractThumbnail = ({ imageLinks }) => {
  const DEFAULT_THUMBNAIL = "icons/logo.svg";
  if (!imageLinks || !imageLinks.thumbnail) {
    return DEFAULT_THUMBNAIL;
  }
  return imageLinks.thumbnail.replace("http://", "https://");
};

const getRandomColor = () => {
  const hex = Math.floor(Math.random() * 16777215)
    .toString(16)
    .padStart(6, "0");
  return `#${hex}40`;
};

// Escape quotes so author/subject names with ' don't break onclick
const escapeHtml = (str) => String(str || "").replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[char]));

// Reusable Book Card HTML
const createBookCards = (items) => {
  return items
    .map(({ id, accessInfo = {}, volumeInfo = {} }) => {
      const title = volumeInfo.title || "Untitled Book";
      const authors = Array.isArray(volumeInfo.authors)
        ? volumeInfo.authors.join(", ")
        : "Unknown Author";
      const category = Array.isArray(volumeInfo.categories)
        ? volumeInfo.categories[0]
        : "Others";
      const cardId = `book-${nextBookCardId++}`;
      booksByCardId.set(cardId, { ...volumeInfo, ...accessInfo, title, authors, volumeId: id });

      return `
        <div class='book' role='button' tabindex='0' data-book-id='${cardId}' aria-label='Open ${escapeHtml(title)}' style='background: linear-gradient(${getRandomColor()}, rgba(0, 0, 0, 0));'>
          <img class='thumbnail' src='${extractThumbnail(volumeInfo)}' alt='Cover of ${escapeHtml(title)}'>
          <div class='book-info'>
            <h3 class='book-title'>${escapeHtml(title)}</h3>
            <div class='book-authors' onclick="event.stopPropagation();updateFilter(this, 'author');">${escapeHtml(authors)}</div>
            <div class='info' onclick="event.stopPropagation();updateFilter(this, 'subject');" style='background-color: ${getRandomColor()};'>${escapeHtml(category)}</div>
          </div>
        </div>
      `;
    })
    .join("");
};

const readerModal = document.getElementById("reader-modal");
const readerClose = document.getElementById("reader-close");
const readerLoading = document.getElementById("reader-loading");
const readerFrame = document.getElementById("reader-frame");
const readerCanvas = document.getElementById("reader-canvas");

let googleBooksReady = false;
if (window.google?.books) {
  window.google.books.load();
  window.google.books.setOnLoadCallback(() => {
    googleBooksReady = true;
  });
}

const closeReader = () => {
  if (!readerModal) return;
  readerModal.hidden = true;
  if (readerFrame) {
    readerFrame.hidden = true;
    readerFrame.src = "about:blank";
  }
  if (readerCanvas) {
    readerCanvas.hidden = true;
    readerCanvas.innerHTML = "";
  }
  document.body.style.overflow = "";
};

if (readerClose) readerClose.addEventListener("click", closeReader);
if (readerModal) {
  const backdrop = readerModal.querySelector(".reader-backdrop");
  if (backdrop) backdrop.addEventListener("click", closeReader);
}
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && readerModal && !readerModal.hidden) {
    closeReader();
  }
});

const getEmbedUrl = (book, readerUrl) => {
  if (book.volumeId) {
    return `https://books.google.com/books?id=${encodeURIComponent(book.volumeId)}&lpg=PP1&pg=PP1&output=embed`;
  }
  if (book.isbn) {
    return `https://books.google.com/books?vid=ISBN${encodeURIComponent(book.isbn)}&output=embed`;
  }
  if (readerUrl) {
    try {
      const url = new URL(readerUrl);
      if (/(^|\.)archive\.org$/i.test(url.hostname) && url.pathname.startsWith("/details/")) {
        const id = url.pathname.replace(/^\/details\//, "").split("/")[0];
        if (id) return `https://archive.org/embed/${encodeURIComponent(id)}`;
      }
      if (/(^|\.)google\.(com|co\.[a-z]{2}|com\.[a-z]{2})$/i.test(url.hostname)) {
        url.protocol = "https:";
        url.searchParams.set("output", "embed");
        return url.href;
      }
    } catch {
      return null;
    }
  }
  return null;
};

const openBook = async (book) => {
  if (!readerModal) return;

  readerLoading.hidden = false;
  readerFrame.hidden = true;
  readerFrame.src = "about:blank";
  if (readerCanvas) {
    readerCanvas.hidden = true;
    readerCanvas.innerHTML = "";
  }

  readerModal.hidden = false;
  document.body.style.overflow = "hidden";

  let iaId = book.ia || null;
  if (!iaId && book.title) {
    try {
      const searchRes = await fetchArchiveBooks(buildArchiveQuery(book.title, true), 0, 1);
      iaId = searchRes.items?.[0]?.volumeInfo?.ia || null;
    } catch (error) {
      console.warn("Archive.org lookup failed:", error);
    }
  }

  if (iaId) {
    readerFrame.onload = () => {
      readerLoading.hidden = true;
    };
    readerFrame.src = `https://archive.org/embed/${encodeURIComponent(iaId)}`;
    readerFrame.hidden = false;
    setTimeout(() => {
      readerLoading.hidden = true;
    }, 4000);
    return;
  }

  closeReader();
};

document.addEventListener("click", (event) => {
  const card = event.target.closest(".book[data-book-id]");
  if (card && !event.target.closest(".book-authors, .info")) {
    const book = booksByCardId.get(card.dataset.bookId);
    if (book) openBook(book);
  }
});
document.addEventListener("keydown", (event) => {
  if ((event.key === "Enter" || event.key === " ") && event.target.matches(".book[data-book-id]")) {
    event.preventDefault();
    const book = booksByCardId.get(event.target.dataset.bookId);
    if (book) openBook(book);
  }
});
// 2. Category Shelves Loader
const drawChartBook = async (subject, startIndex = 0) => {
  const cbookContainer = document.querySelector(`.${subject}`);
  if (!cbookContainer) return;

  cbookContainer.innerHTML = `<div class='prompt'><div class="loader"></div></div>`;

  try {
    const cdata = await getBooks(`subject:${subject}`, startIndex, 6);

    if (cdata.error) {
      cbookContainer.innerHTML = `<div class='prompt'>ツ Limit exceeded! Try after some time</div>`;
    } else if (!cdata.totalItems || cdata.totalItems === 0) {
      cbookContainer.innerHTML = `<div class='prompt'>ツ No results, try a different term!</div>`;
    } else if (!cdata.items || cdata.items.length === 0) {
      cbookContainer.innerHTML = `<div class='prompt'>ツ There is no more result!</div>`;
    } else {
      cbookContainer.innerHTML = createBookCards(cdata.items);
    }
  } catch (err) {
    console.error("Shelf load error:", err);
    cbookContainer.innerHTML = `<div class='prompt'>${err.message || "Could not load books. Check your internet connection."}</div>`;
  }
};

// 3. Search Books Loader
const drawListBook = async () => {
  if (!bookContainer || !searchBooks) return;

  const query = searchBooks.value.trim();
  if (query !== "") {
    bookContainer.style.display = "flex";
    bookContainer.innerHTML = `<div class='prompt'><div class="loader"></div></div>`;

    try {
      const data = await getBooks(query, 0, 6);

      if (data.error) {
        bookContainer.innerHTML = `<div class='prompt'>ツ Limit exceeded! Try after some time</div>`;
      } else if (!data.totalItems || data.totalItems === 0 || !data.items) {
        bookContainer.innerHTML = `<div class='prompt'>ツ No results, try a different term!</div>`;
      } else {
        bookContainer.innerHTML = createBookCards(data.items);
      }
    } catch (err) {
      console.error("Search error:", err);
      bookContainer.innerHTML = `<div class='prompt'>${err.message || "Could not search books. Check your internet connection."}</div>`;
    }
  } else {
    bookContainer.style.display = "none";
  }
};

// 4. Working Debounce
let debounceTimer;
const debounce = (fn, time) => {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(fn, time);
};

const updateFilter = (el, f) => {
  const mainEl = document.getElementById("main");
  if (mainEl) mainEl.scrollIntoView({ behavior: "smooth" });

  let prefix = "";
  if (f === "author") prefix = "inauthor:";
  if (f === "subject") prefix = "subject:";

  if (searchBooks) {
    searchBooks.value = prefix + el.textContent.trim();
    drawListBook();
  }
};

if (searchBooks) {
  searchBooks.addEventListener("input", () => debounce(drawListBook, 600));
}

// 5. Staggered loading so Google API doesn't block with 429 error
document.addEventListener("DOMContentLoaded", () => {
  const subjects = [
    "love",
    "feminism",
    "inspirational",
    "authors",
    "fiction",
    "poetry",
    "fantasy",
    "romance",
  ];

  subjects.forEach((subject, index) => {
    setTimeout(() => {
      drawChartBook(subject, 0);
    }, index * 250); // 250ms gap between each request
  });
});

// 6. Scroll Spy Navigation
const mainNavLinks = document.querySelectorAll(".scrolltoview");
window.addEventListener("scroll", () => {
  const fromTop = window.scrollY + 64;
  mainNavLinks.forEach((link) => {
    if (!link.hash) return;
    const section = document.querySelector(link.hash);
    if (!section) return;

    if (
      section.offsetTop <= fromTop &&
      section.offsetTop + section.offsetHeight > fromTop
    ) {
      link.classList.add("current");
    } else {
      link.classList.remove("current");
    }
  });
});

// 7. Theme Switcher (Safe Checks)
const toggleSwitch = document.querySelector('.theme-switch input[type="checkbox"]');
const metaTheme = document.querySelector("meta[name=theme-color]");

const readStorage = (key) => {
  try { return localStorage.getItem(key); } catch { return null; }
};
const writeStorage = (key, value) => {
  try { localStorage.setItem(key, value); } catch { /* Storage may be disabled. */ }
};

const applyTheme = (theme) => {
  document.documentElement.setAttribute("data-theme", theme);
  if (metaTheme) {
    metaTheme.setAttribute("content", theme === "dark" ? "#090b28" : "#ffffff");
  }
  if (toggleSwitch) {
    toggleSwitch.checked = theme === "dark";
  }
  writeStorage("marcdownTheme", theme);
};

applyTheme(readStorage("marcdownTheme") === "dark" ? "dark" : "light");

if (toggleSwitch) {
  toggleSwitch.addEventListener("change", ({ target }) => {
    applyTheme(target.checked ? "dark" : "light");
  });
}

// 8. Per-Subject Pagination (Har shelf ka alag page index)
const subjectIndices = {};

const next = (subject) => {
  subjectIndices[subject] = (subjectIndices[subject] || 0) + 6;
  const prevBtn = document.getElementById(`${subject}-prev`);
  if (prevBtn) prevBtn.style.display = "inline-flex";
  drawChartBook(subject, subjectIndices[subject]);
};

const prev = (subject) => {
  subjectIndices[subject] = Math.max(0, (subjectIndices[subject] || 0) - 6);
  const prevBtn = document.getElementById(`${subject}-prev`);
  if (prevBtn) {
    prevBtn.style.display = subjectIndices[subject] === 0 ? "none" : "inline-flex";
  }
  drawChartBook(subject, subjectIndices[subject]);
};

// 9. Modal (Safe Checks)
const modal = document.querySelector(".modal");
const trigger = document.querySelector(".trigger");
const closeButton = document.querySelector(".close-button");

if (modal && trigger && closeButton) {
  const toggleModal = () => modal.classList.toggle("show-modal");
  window.toggleModal = toggleModal;
  trigger.addEventListener("click", toggleModal);
  closeButton.addEventListener("click", toggleModal);
  window.addEventListener("click", ({ target }) => {
    if (target === modal) toggleModal();
  });
}

// 10. PWA Installation
let pwaInstalled = readStorage("pwaInstalled") === "yes";
if (
  window.matchMedia("(display-mode: standalone)").matches ||
  window.navigator.standalone === true
) {
  writeStorage("pwaInstalled", "yes");
  pwaInstalled = true;
}

const installBtn = document.getElementById("installPWA");
if (installBtn) {
  installBtn.style.display = pwaInstalled ? "none" : "inline-flex";
}

let deferredPrompt = null;
window.addEventListener("beforeinstallprompt", (e) => {
  deferredPrompt = e;
});

async function installPWA() {
  if (deferredPrompt) {
    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    console.log(outcome === "accepted" ? "PWA installed" : "PWA dismissed");
    deferredPrompt = null;
  }
}

window.addEventListener("appinstalled", () => {
  writeStorage("pwaInstalled", "yes");
  pwaInstalled = true;
  if (installBtn) installBtn.style.display = "none";
});
