(function (root) {
  'use strict';

  function esc(str) {
    return String(str ?? '').replace(/[&<>"']/g, (ch) => (
      ch === '&' ? '&amp;' :
      ch === '<' ? '&lt;' :
      ch === '>' ? '&gt;' :
      ch === '"' ? '&quot;' : '&#39;'
    ));
  }

  function safeUrl(url) {
    const trimmed = String(url || '').trim();
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    return null;
  }

  function parseFileLink(rawUrl) {
    let body = rawUrl.replace(/^file:\/\//i, '');
    let hash = '';
    const hashIdx = body.indexOf('#');
    if (hashIdx >= 0) {
      hash = body.slice(hashIdx + 1);
      body = body.slice(0, hashIdx);
    }
    try { body = decodeURIComponent(body); } catch { return null; }
    body = body.replace(/^\/(?=[A-Za-z]:[\\/])/, '');
    const suffix = /:(\d+)(?:-(\d+))?$/.exec(body);
    if (suffix) body = body.slice(0, suffix.index);
    const path = body.replace(/^[A-Za-z]:/, '');
    if (!path || /^[\\/]{2}/.test(path) || /[:<>"|?*\x00-\x1f]/.test(path)) return null;
    const lines = /^L?(\d+)(?:-L?(\d+))?$/i.exec(hash) || suffix;
    const lineStart = Number(lines?.[1]) || 0;
    const lineEnd = Number(lines?.[2]) || lineStart;
    return { path: body, lineStart, lineEnd };
  }

  const REL_FILE_EXT_RE = /^(?:\.{1,2}[\\/])?(?:[\w.\-@ Chinese\u4e00-\u9fa5]+[\\/])+[\w.\-@ \u4e00-\u9fa5]+\.(?:js|mjs|cjs|ts|tsx|jsx|rs|css|scss|less|html|htm|json|md|py|sh|ps1|bat|cmd|toml|yml|yaml|xml|sql|kt|kts|java|swift|go|c|cc|cpp|h|hpp|txt|ini|cfg|conf|env|svg|png|jpe?g|webp|gif)(?::(\d+)(?:-(\d+))?)?$/i;
  const DESKTOP_PREVIEW_FILE = /\.(?:mp4|m4v|mov|webm|ogv|mp3|m4a|wav|ogg|oga|opus|flac|png|jpe?g|webp|gif|bmp|avif|ico|svg|pdf|docx?|xlsx?|pptx?|odt|ods|odp|epub|rtf|html?|md|txt|csv|tsv)$/i;

  // The Android action fetches a file. Its desktop counterpart can open folders as well.
  const fileLinksOnly = root.document?.body?.classList.contains('mobile-wb') === true;
  const namedFiles = new Set((
    'readme license licence copying notice changelog authors contributing makefile gnumakefile ' +
    'dockerfile containerfile jenkinsfile gemfile rakefile procfile .gitignore .gitattributes ' +
    '.gitmodules .gitkeep .editorconfig .env .npmrc .nvmrc .dockerignore'
  ).split(' '));

  function isFileTarget(path) {
    const name = path.split(/[\\/]/).pop().toLowerCase();
    if (namedFiles.has(name)) return true;
    const dot = name.lastIndexOf('.');
    const suffix = name.slice(dot + 1);
    return dot > 0 && /^[a-z0-9]{1,16}$/.test(suffix) && /[a-z]/.test(suffix) && !/^(?:app|xcodeproj|xcworkspace)$/.test(suffix);
  }

  function parseInlinePath(code) {
    const trimmed = String(code || '').trim();
    if (!trimmed || trimmed.length > 260) return null;
    const lines = /:(\d+)(?:-(\d+))?$/.exec(trimmed);
    const pathPart = lines ? trimmed.slice(0, lines.index) : trimmed;
    const lineStart = Number(lines?.[1]) || 0;
    const lineEnd = Number(lines?.[2]) || lineStart;
    if (fileLinksOnly && !isFileTarget(pathPart)) return null;
    // A path that names a file may hold spaces ("/Users/me/chart 1.png").
    const rest = isFileTarget(pathPart) ? /^[^\r\n\t<>"'|?*]+$/ : /^[^\s<>"'|?*]+$/;
    const isWinPath = /^[A-Za-z]:[\\/]../.test(pathPart) && rest.test(pathPart);
    const isPosixPath = /^\/(?:Users|Volumes|private|home|root|opt|etc|var|tmp|mnt|srv)\/./.test(pathPart) && rest.test(pathPart);
    const desktopPreview = !fileLinksOnly && DESKTOP_PREVIEW_FILE.test(pathPart) &&
      !/^[\\/]{2}|[:<>"|?*\x00-\x1f]/.test(pathPart.replace(/^[A-Za-z]:[\\/]/, ''));
    const isRelFile = REL_FILE_EXT_RE.test(trimmed) ||
      desktopPreview || (fileLinksOnly &&
      /^(?:[\w.@ \u4e00-\u9fff-]+[\\/])+[\w.@ \u4e00-\u9fff-]+$/.test(pathPart) &&
      (namedFiles.has(pathPart.split(/[\\/]/).pop().toLowerCase()) ||
        /\.(?:apk|aab|ipa|pdf|epub|csv|tsv|docx?|xlsx?|pptx?|zip|7z|rar|gz|tar|mp[34]|m4a|wav|mov|webm)$/i.test(pathPart)));
    // Android forwards ~/ to the selected computer. Its file-only check
    // above keeps folders and application bundles out of the download UI.
    const isHomeFile = fileLinksOnly && /^~\/[^/\\]/.test(pathPart) && rest.test(pathPart);
    if (isWinPath || isPosixPath || isHomeFile || isRelFile) {
      return { path: pathPart, lineStart, lineEnd };
    }
    return null;
  }

  function filePillIcon() {
    return '<svg class="wb-file-ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 1.5h5.2L12.5 4.8V14.5H4V1.5Z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M9 1.5V5h3.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>';
  }

  function citationCardIcon(kindClass) {
    if (kindClass === 'is-excel') {
      return '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="2.5" y="3" width="15" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M2.5 7.5h15M2.5 12h15M8 3v14M13 3v14" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>';
    }
    return '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 2.5h6.5L15.5 6.5V17.5H5V2.5Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M11 2.5V7h4.5M7.5 10.5h5M7.5 13.5h5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }

  function parseCodexDirectiveAt(line, start) {
    let i = start;
    if (i >= line.length || line[i] !== ':') return null;
    while (i < line.length && line[i] === ':' && i - start < 2) i++;
    const nameStart = i;
    if (!/^codex-/i.test(line.slice(nameStart, nameStart + 6))) return null;
    while (i < line.length && /[A-Za-z0-9_-]/.test(line[i])) i++;
    const name = line.slice(nameStart, i).toLowerCase();
    if (name !== 'codex-file-citation' && name !== 'codex-followup') return null;

    let bracketText = null;
    if (i < line.length && line[i] === '[') {
      const close = line.indexOf(']', i + 1);
      if (close < 0) return null;
      bracketText = line.slice(i + 1, close);
      i = close + 1;
    }

    const attrs = Object.create(null);
    if (i < line.length && line[i] === '{') {
      i++;
      while (i < line.length) {
        while (i < line.length && /\s/.test(line[i])) i++;
        if (i >= line.length) return null;
        if (line[i] === '}') {
          return { name, bracketText, attrs, endIndex: i + 1 };
        }
        const keyStart = i;
        while (i < line.length && /[A-Za-z0-9_-]/.test(line[i])) i++;
        if (i === keyStart) return null;
        const key = line.slice(keyStart, i).toLowerCase();
        while (i < line.length && /\s/.test(line[i])) i++;
        if (i < line.length && line[i] === '=') {
          i++;
          while (i < line.length && /\s/.test(line[i])) i++;
          if (i >= line.length) return null;
          let value = '';
          if (line[i] === '"' || line[i] === "'") {
            const quote = line[i++];
            let closed = false;
            while (i < line.length) {
              const ch = line[i++];
              if (ch === '\\' && i < line.length) {
                const next = line[i];
                if (next === quote || next === '\\') {
                  value += next;
                  i++;
                } else {
                  value += ch;
                }
              } else if (ch === quote) {
                closed = true;
                break;
              } else {
                value += ch;
              }
            }
            if (!closed) return null;
          } else {
            const vStart = i;
            while (i < line.length && !/\s/.test(line[i]) && line[i] !== '}') i++;
            value = line.slice(vStart, i);
          }
          attrs[key] = value;
        } else {
          attrs[key] = 'true';
        }
      }
      return null;
    }
    return bracketText !== null ? { name, bracketText, attrs, endIndex: i } : null;
  }

  function toCodexCitation(parsed) {
    if (!parsed || parsed.name !== 'codex-file-citation') return null;
    const rawPath = String(parsed.attrs.path || '').trim();
    if (!rawPath) return null;
    const fileName = rawPath.split(/[\\/]/).filter(Boolean).pop() || rawPath;
    const displayName = (parsed.bracketText || parsed.attrs.label || parsed.attrs.title || '').trim() || fileName;
    const ext = (displayName.includes('.') ? displayName.split('.').pop() : '').toLowerCase();
    const artifactKind = String(parsed.attrs.artifact_kind || parsed.attrs.kind || '').toLowerCase();
    const isExcel = artifactKind === 'workbook' || /^(?:xlsx|xlsm|xls|xlsb|ods)$/.test(ext);
    const isWord = artifactKind === 'document' || /^(?:docx|doc|rtf|odt)$/.test(ext);
    const isPpt = artifactKind === 'presentation' || /^(?:pptx|ppt|key|odp)$/.test(ext);
    const isPdf = artifactKind === 'pdf' || ext === 'pdf';
    const kindClass = isExcel ? 'is-excel' : isWord ? 'is-word' : isPpt ? 'is-ppt' : isPdf ? 'is-pdf' : 'is-file';
    const kindLabel = isExcel ? 'Excel'
      : isWord ? 'Word'
      : isPpt ? 'PowerPoint'
      : isPdf ? 'PDF'
      : /^(?:csv|tsv)$/.test(ext) ? '表格文件'
      : /^(?:png|jpe?g|gif|webp|bmp|svg|heic|avif)$/.test(ext) ? '图片'
      : /^(?:mp4|m4v|mov|webm|mkv|avi)$/.test(ext) ? '视频'
      : /^(?:mp3|m4a|wav|flac|ogg|aac)$/.test(ext) ? '音频'
      : /^(?:md|markdown)$/.test(ext) ? 'Markdown'
      : /^(?:html?)$/.test(ext) ? '网页'
      : '文件';
    const sheet = String(parsed.attrs.sheet || '').trim();
    const range = String(parsed.attrs.range || '').trim();
    const page = String(parsed.attrs.page_number || parsed.attrs.page || '').trim();
    const locParts = [sheet, range, page ? `第 ${page} 页` : ''].filter(Boolean);
    const subtitle = [kindLabel, ...locParts].join(' · ');
    const inlineLabel = locParts.length ? `${displayName} (${locParts.join(' · ')})` : displayName;
    return { path: rawPath, displayName, kindClass, kindLabel, subtitle, inlineLabel };
  }

  function renderCodexCitationCard(c) {
    return `<div class="wb-file-card-wrap"><button type="button" class="wb-file-card ${c.kindClass}" data-open-path="${esc(c.path)}" title="${esc(c.path)}">` +
      `<span class="wb-file-card-ico" aria-hidden="true">${citationCardIcon(c.kindClass)}</span>` +
      `<span class="wb-file-card-meta"><strong class="wb-file-card-name">${esc(c.displayName)}</strong><small class="wb-file-card-sub">${esc(c.subtitle)}</small></span>` +
      `<span class="wb-file-card-act">打开</span></button></div>`;
  }

  function renderCodexCitationInline(c) {
    return `<button type="button" class="wb-file-link" data-open-path="${esc(c.path)}" title="${esc(c.path)}">${filePillIcon()}<span>${esc(c.inlineLabel)}</span></button>`;
  }

  function parseStandaloneCodexCitations(line) {
    if (!/codex-file-citation/i.test(line)) return null;
    const list = [];
    let i = 0;
    while (i < line.length) {
      while (i < line.length && /\s/.test(line[i])) i++;
      if (i >= line.length) break;
      const parsed = parseCodexDirectiveAt(line, i);
      const c = toCodexCitation(parsed);
      if (!c) return null;
      list.push(c);
      i = parsed.endIndex;
    }
    return list.length ? list : null;
  }

  function rewriteInlineCodexLine(line, inlines, inlinePrefix) {
    if (!/codex-/i.test(line)) return line;
    let out = '';
    let i = 0;
    while (i < line.length) {
      if (line[i] === '`') {
        let ticks = 0;
        while (i + ticks < line.length && line[i + ticks] === '`') ticks++;
        let close = i + ticks;
        let found = -1;
        while (close < line.length) {
          if (line[close] === '`') {
            let run = 0;
            while (close + run < line.length && line[close + run] === '`') run++;
            if (run === ticks) { found = close; break; }
            close += run;
          } else close++;
        }
        if (found >= 0) {
          out += line.slice(i, found + ticks);
          i = found + ticks;
        } else {
          out += line.slice(i, i + ticks);
          i += ticks;
        }
        continue;
      }
      if (line[i] === ':') {
        const parsed = parseCodexDirectiveAt(line, i);
        if (parsed) {
          if (parsed.name === 'codex-file-citation') {
            const c = toCodexCitation(parsed);
            if (c) {
              const token = `${inlinePrefix}${inlines.length}\uE002`;
              inlines.push(renderCodexCitationInline(c));
              out += token;
              i = parsed.endIndex;
              continue;
            }
          } else if (parsed.name === 'codex-followup') {
            out += String(parsed.bracketText || '').trim();
            i = parsed.endIndex;
            continue;
          }
        }
      }
      out += line[i++];
    }
    return out;
  }

  function extractCodexDirectives(raw, { allowCards = true } = {}) {
    const src = String(raw ?? '');
    if (!/codex-/i.test(src)) return { text: src, cards: [], inlines: [], cardPrefix: '', inlinePrefix: '' };
    let salt = 0;
    while (src.includes(`\uE001CDX${salt}:`) || src.includes(`\uE002CDI${salt}:`)) salt++;
    const cardPrefix = `\uE001CDX${salt}:`;
    const inlinePrefix = `\uE002CDI${salt}:`;
    const cards = [];
    const inlines = [];
    const lines = src.replace(/\r\n/g, '\n').split('\n');
    const out = [];
    let fence = null;
    for (const line of lines) {
      if (fence) {
        const closeMatch = /^\s*(?:>\s*)*(`{3,}|~{3,})\s*$/.exec(line);
        if (closeMatch && closeMatch[1][0] === fence[0] && closeMatch[1].length >= fence.length) fence = null;
        out.push(line);
        continue;
      }
      const openMatch = /^\s*(?:>\s*)*(`{3,}|~{3,})/.exec(line);
      if (openMatch) {
        fence = openMatch[1];
        out.push(line);
        continue;
      }
      const standalone = allowCards ? parseStandaloneCodexCitations(line) : null;
      if (standalone) {
        for (const c of standalone) {
          const token = `${cardPrefix}${cards.length}\uE001`;
          cards.push(renderCodexCitationCard(c));
          out.push('', token, '');
        }
      } else {
        out.push(rewriteInlineCodexLine(line, inlines, inlinePrefix));
      }
    }
    return { text: out.join('\n'), cards, inlines, cardPrefix, inlinePrefix };
  }

  function restoreCodexDirectives(html, { cards, inlines, cardPrefix, inlinePrefix }) {
    let out = html;
    if (cards.length) {
      for (let idx = 0; idx < cards.length; idx++) {
        const token = `${cardPrefix}${idx}\uE001`;
        out = out.replace(`<p class="wb-p">${token}</p>`, cards[idx]).replace(token, cards[idx]);
      }
    }
    if (inlines.length) {
      for (let idx = 0; idx < inlines.length; idx++) {
        out = out.replaceAll(`${inlinePrefix}${idx}\uE002`, inlines[idx]);
      }
    }
    return out;
  }

  const PY_KW = new Set('and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield'.split(' '));
  const PY_LIT = new Set('True False None self cls len range print int float str list dict set tuple bool min max sum abs round enumerate zip isinstance type'.split(' '));
  const CLANG_KW = new Set('abstract as async await break case catch class const continue data default do else enum export extends final finally fn for fun func function if implements import in interface internal is let match new object override package private protected pub public return sealed static struct super suspend switch throw try type val var void when while'.split(' '));
  const CLANG_LIT = new Set('true false null nil undefined this super NaN Infinity'.split(' '));
  const SH_KW = new Set('if then else elif fi for in do done while case esac function local export return exit set'.split(' '));
  const SQL_KW = new Set('SELECT FROM WHERE JOIN LEFT RIGHT INNER OUTER ON GROUP BY ORDER ASC DESC LIMIT OFFSET INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE INDEX DROP ALTER AS AND OR NOT IN IS NULL DISTINCT UNION HAVING CASE WHEN THEN ELSE END COUNT SUM AVG'.split(' '));
  const CODE_TOKEN_RE = /("""[\s\S]*?"""|'''[\s\S]*?''')|(#[^\n]*|\/\/[^\n]*|\/\*[\s\S]*?\*\/|--\s[^\n]*)|([fFrRbBuU]{0,2}"(?:\\.|[^"\\\n])*"|[fFrRbBuU]{0,2}'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|(\b0[xX][0-9a-fA-F_]+\b|\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|(\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

  // Lightweight single-pass syntax highlighter matching Android WechatMarkdownRenderer (.hljs-* tokens).
  function highlightCode(code, language) {
    const src = String(code ?? '');
    if (!src) return '';
    const lang = String(language || '').trim().toLowerCase();
    if (/^(?:text|txt|plain|plaintext|markdown|md)$/.test(lang)) return esc(src);
    const isJson = lang === 'json' || lang === 'jsonc';
    const isPy = lang === 'python' || lang === 'py' || lang === 'python3';
    const isSh = /^(?:bash|sh|shell|zsh|powershell|ps1)$/.test(lang);
    const isSql = lang === 'sql';
    const isClang = /^(?:js|javascript|ts|typescript|jsx|tsx|kt|kotlin|java|c|cpp|c\+\+|h|hpp|go|rust|rs|swift|cs|csharp|css|scss|less)$/.test(lang);
    const keywords = isPy ? PY_KW : isSh ? SH_KW : isSql ? SQL_KW : isClang ? CLANG_KW : isJson ? null : null;
    const allKw = !keywords && !isJson ? new Set([...PY_KW, ...CLANG_KW]) : keywords;
    const literals = isPy ? PY_LIT : isJson ? new Set(['true', 'false', 'null']) : new Set([...CLANG_LIT, ...PY_LIT]);

    let out = '';
    let cursor = 0;
    let expectFn = false;
    CODE_TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = CODE_TOKEN_RE.exec(src)) !== null) {
      if (m.index > cursor) {
        const gap = src.slice(cursor, m.index);
        out += esc(gap);
        if (/\S/.test(gap)) expectFn = false;
      }
      const text = m[0];
      const escaped = esc(text);
      if (m[1]) {
        out += `<span class="hljs-string">${escaped}</span>`;
        expectFn = false;
      } else if (m[2]) {
        const isHash = text.startsWith('#');
        const isDash = text.startsWith('--');
        const valid = isHash ? (!isClang && !isJson && !isSql) : isDash ? isSql : (!isPy && !isSh);
        out += valid ? `<span class="hljs-comment">${escaped}</span>` : escaped;
        expectFn = false;
      } else if (m[3]) {
        const nextChar = src.slice(m.index + text.length).match(/\S/)?.[0];
        const cls = isJson && nextChar === ':' ? 'hljs-attr' : 'hljs-string';
        out += `<span class="${cls}">${escaped}</span>`;
        expectFn = false;
      } else if (m[4]) {
        out += `<span class="hljs-number">${escaped}</span>`;
        expectFn = false;
      } else if (m[5]) {
        const lookup = isSql ? text.toUpperCase() : text;
        if (expectFn) {
          out += `<span class="hljs-function">${escaped}</span>`;
          expectFn = false;
        } else if (allKw && allKw.has(lookup)) {
          out += `<span class="hljs-keyword">${escaped}</span>`;
          expectFn = /^(?:def|function|fun|func|fn|class)$/.test(text);
        } else if (literals.has(text)) {
          out += `<span class="hljs-literal">${escaped}</span>`;
          expectFn = false;
        } else {
          out += escaped;
          expectFn = false;
        }
      } else {
        out += escaped;
        expectFn = false;
      }
      cursor = m.index + text.length;
    }
    if (cursor < src.length) out += esc(src.slice(cursor));
    return out;
  }

  const CJK_BOLD_SENTINEL = '\uE000';
  const CJK_EDGE_PUNCT_RE = /^[\u3000-\u303f\uff00-\uffef“”‘’—…（）【】《》「」『』]|[\u3000-\u303f\uff00-\uffef“”‘’—…（）【】《》「」『』]$/;
  // Help CommonMark parse Chinese bold spans touching CJK punctuation like **“重点”**说明 outside code.
  function fixCjkEmphasis(raw) {
    const src = String(raw ?? '');
    if (!src.includes('**') || src.includes(CJK_BOLD_SENTINEL)) return { text: src, dirty: false };
    const parts = src.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g);
    let dirty = false;
    const text = parts.map((part, idx) => (idx % 2 === 1 ? part : part.replace(/\*\*([^\n*]+)\*\*/g, (full, inner) => {
      if (!inner.trim() || inner.startsWith(' ') || inner.endsWith(' ') || !CJK_EDGE_PUNCT_RE.test(inner)) return full;
      dirty = true;
      return `**${CJK_BOLD_SENTINEL}${inner}${CJK_BOLD_SENTINEL}**`;
    }))).join('');
    return { text, dirty };
  }

  // Keep one offline parser for live replies, history, side chat and file previews.
  const MarkdownIt = typeof module !== 'undefined' && module.exports
    ? require('./vendor/markdown-it-15.0.3.min.js') : root.markdownit;
  const parser = MarkdownIt({ html: false, breaks: true, linkify: false });
  const rules = parser.renderer.rules;
  const validate = parser.validateLink.bind(parser);
  parser.validateLink = url => /^file:\/\/\//i.test(url) || validate(url);

  function projectLink(url, relativeOnly = false) {
    // markdown-it percent-encodes Windows backslashes. Recognize a local drive
    // before treating a leading name and colon as a URL scheme.
    if (/^(?:file:\/\/\/|\/?[A-Za-z]:(?:[\\/]|%5c)|\/(?:Users|Volumes|private|home|root|opt|etc|var|tmp|mnt|srv)\/)/i.test(url)) {
      return relativeOnly ? null : parseFileLink(url);
    }
    if (/^(?:[a-z][a-z\d+.-]*:|[\\/#?])/i.test(url)) return null;
    let path = url.split('#')[0];
    try { path = decodeURIComponent(path); } catch { return null; }
    if (!path || /[:\\\x00-\x1f<>"|?*]/.test(path) || path.startsWith('/')) return null;
    const lines = /#L(\d+)(?:-L?(\d+))?$/i.exec(url);
    return { path, lineStart: Number(lines?.[1]) || 0, lineEnd: Number(lines?.[2] || lines?.[1]) || 0 };
  }

  function linkParts(url) {
    const ref = projectLink(url);
    if (ref && (!fileLinksOnly || isFileTarget(ref.path))) return fileParts(ref, 'wb-file-link');
    if (safeUrl(url)) return [`<a class="wb-link" href="${esc(url)}" data-external-url="${esc(url)}" target="_blank" rel="noopener noreferrer">`, '</a>'];
    return ['', ''];
  }

  function fileParts(ref, className) {
    const lines = ref.lineStart ? ` data-line-start="${ref.lineStart}" data-line-end="${ref.lineEnd || ref.lineStart}"` : '';
    return [`<button type="button" class="${className}" data-open-path="${esc(ref.path)}"${lines} title="${esc(ref.path)}">${filePillIcon()}<span>`, '</span></button>'];
  }

  rules.link_open = (tokens, i, options, env) => {
    const [open, close] = linkParts(tokens[i].attrGet('href'));
    env.workbenchLinkEnd = close;
    return open;
  };
  rules.link_close = (tokens, i, options, env) => {
    const close = env.workbenchLinkEnd;
    delete env.workbenchLinkEnd;
    return close;
  };
  rules.image = (tokens, i, options, env, renderer) => {
    const t = tokens[i];
    const src = t.attrGet('src') || '';
    const alt = renderer.renderInlineAsText(t.children || [], options, env);
    const ref = env.documentImages && projectLink(src, true);
    if (ref && /\.(?:png|jpe?g|gif|webp|ico)$/i.test(ref.path)) {
      const label = esc(alt || ref.path.split('/').pop());
      const image = `<img class="cd-document-image" data-document-image="${esc(ref.path)}" alt="${label}" decoding="async">`;
      if (env.workbenchLinkEnd !== undefined) return image;
      return `<button type="button" class="wb-file-link cd-document-picture" data-open-path="${esc(ref.path)}" title="${label}">${image}</button>`;
    }
    const label = esc(alt || '图片');
    return env.workbenchLinkEnd !== undefined ? label : linkParts(src).join(label);
  };
  rules.code_inline = (tokens, i, options, env) => {
    const code = tokens[i].content;
    const ref = env.workbenchLinkEnd === undefined && parseInlinePath(code);
    return ref ? fileParts(ref, 'wb-path-pill').join(esc(code)) : `<code class="wb-inline-code">${esc(code)}</code>`;
  };
  rules.fence = rules.code_block = (tokens, i) => {
    const token = tokens[i];
    const lang = token.info.trim().split(/\s+/)[0] || 'text';
    const code = token.content.replace(/\n$/, '');
    const highlighted = highlightCode(code, lang);
    return `<div class="wb-code-block"><div class="wb-code-head"><span class="wb-code-dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="wb-code-lang">${esc(lang)}</span>` +
      `<button type="button" class="wb-code-copy" data-copy-code="${esc(encodeURIComponent(code.toWellFormed()))}">复制</button></div>` +
      `<pre class="wb-pre"><code>${highlighted}</code></pre></div>`;
  };
  rules.table_open = () => '<div class="wb-table-wrap"><table class="wb-table">';
  rules.table_close = () => '</table></div>';
  rules.hr = () => '<hr class="wb-hr">';
  const classes = { bullet_list_open: 'wb-list', ordered_list_open: 'wb-list wb-olist', paragraph_open: 'wb-p', blockquote_open: 'wb-quote' };
  for (const [type, cls] of Object.entries(classes)) {
    rules[type] = (tokens, i, options, env, renderer) => {
      tokens[i].attrSet('class', cls);
      return renderer.renderToken(tokens, i, options);
    };
  }
  rules.heading_open = (tokens, i) => {
    const level = Number(tokens[i].tag.slice(1));
    return `<h${Math.min(level + 1, 6)} class="wb-h wb-h${level}">`;
  };
  rules.heading_close = (tokens, i) => '</h' + Math.min(Number(tokens[i].tag.slice(1)) + 1, 6) + '>';

  function formatInline(raw) {
    const codex = extractCodexDirectives(raw, { allowCards: false });
    const { text, dirty } = fixCjkEmphasis(codex.text);
    const out = parser.renderInline(text);
    return restoreCodexDirectives(dirty ? out.replaceAll(CJK_BOLD_SENTINEL, '') : out, codex);
  }
  function renderMarkdown(raw, { documentImages = false } = {}) {
    const codex = extractCodexDirectives(raw, { allowCards: true });
    const { text, dirty } = fixCjkEmphasis(codex.text);
    const rendered = parser.render(text, { documentImages });
    const html = restoreCodexDirectives(dirty ? rendered.replaceAll(CJK_BOLD_SENTINEL, '') : rendered, codex);
    return html.replace(/<li>(<p class="wb-p">)?\[([ xX])\]\s+/g, (_, p, mark) => {
      const checked = mark.toLowerCase() === 'x';
      return `<li class="wb-task-li">${p || ''}<span class="wb-task-box${checked ? ' is-checked' : ''}" aria-hidden="true"></span>`;
    });
  }

  function relativeTime(ts, now = Date.now()) {
    const n = Number(ts) || 0;
    if (!n) return '';
    const diff = Math.max(0, now - n);
    if (diff < 60_000) return '刚刚';
    if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
    if (diff < 86_400_000) return `${Math.floor(diff / 3600_000)} 小时前`;
    if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
    const d = new Date(n);
    return `${d.getMonth() + 1}/${d.getDate()}`;
  }

  function projectLabel(cwd) {
    const s = String(cwd || '').trim().replace(/[\\/]+$/, '');
    if (!s) return '默认目录';
    const parts = s.split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] || s;
  }

  // The note khLink adds for each sent file is for the agent; people see its name and size.
  const UPLOAD_ID = '[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
  const uploadNote = new RegExp(`^\\[(kh ?Link 图片附件|风筑附件|附件)\\] ([^\\r\\n]*?)(?: \\((\\d+) bytes\\))?\\r?\\n(?:路径：[^\\r\\n]*[\\\\/]FengzhuAgentBridge[\\\\/]uploads[\\\\/][^\\r\\n]*[\\\\/]${UPLOAD_ID}-[^\\\\/\\r\\n]+|附件编号：${UPLOAD_ID})(?=\\r?$)`, 'gim');
  function attachmentNotes(text) {
    return String(text ?? '').replace(uploadNote, (_, kind, name, size) => {
      const n = Number(size) || 0;
      const shown = !n ? '' : n >= 1048576 ? `（${(n / 1048576).toFixed(1)} MB）` : n >= 1024 ? `（${(n / 1024).toFixed(1)} KB）` : `（${n} B）`;
      return `${kind.endsWith('图片附件') ? '图片' : '附件'}：${name || '未命名'}${shown}`;
    });
  }

  const api = { attachmentNotes, esc, formatInline, renderMarkdown, highlightCode, relativeTime, projectLabel };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KhWorkbenchMd = api;
})(typeof window === 'undefined' ? globalThis : window);
