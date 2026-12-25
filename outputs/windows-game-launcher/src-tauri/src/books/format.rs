use super::{Book, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use roxmltree::Document;
use scraper::{Html, Selector};
use serde::Serialize;
use std::{
    collections::HashMap,
    io::{Cursor, Read},
};
type Zip<'a> = zip::ZipArchive<Cursor<&'a [u8]>>;

#[derive(Serialize, Default)]
pub struct Chapter {
    title: String,
    text: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    images: Vec<String>,
}

pub fn decode(bytes: &[u8]) -> String {
    if let Some((enc, start)) = encoding_rs::Encoding::for_bom(bytes) {
        return enc.decode(&bytes[start..]).0.into_owned();
    }
    std::str::from_utf8(bytes)
        .map(str::to_owned)
        .unwrap_or_else(|_| encoding_rs::GBK.decode(bytes).0.into_owned())
}

pub fn parse(bytes: &[u8], book: &mut Book) -> Result<Vec<Chapter>> {
    if book.ext == "epub" {
        return epub(bytes, book);
    }
    let text = decode(bytes);
    if text.trim().is_empty() || text.contains('\0') {
        return Err("TXT 内容为空或编码不支持".into());
    }
    static HEADING: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re=HEADING.get_or_init(||regex::Regex::new(r"(?i)^(?:第[〇零一二三四五六七八九十百千万两壹贰叁肆伍陆柒捌玖拾\d\s]+[卷章部篇节回集话]|chapter\s+(?:\d+|[ivxlcdm]+\b)|序章|楔子|尾声|后记|番外)").unwrap());
    let mut chapters = vec![];
    let mut c = Chapter {
        title: "正文".into(),
        ..Default::default()
    };
    for line in text.lines().map(str::trim).filter(|s| !s.is_empty()) {
        let heading = line.len() <= 210 && re.is_match(line);
        if heading || c.text.len() > 48000 {
            if !c.text.is_empty() {
                chapters.push(c);
            }
            c = Chapter {
                title: if heading {
                    line.to_string()
                } else {
                    format!("正文 · {}", chapters.len() + 1)
                },
                ..Default::default()
            };
            if heading {
                continue;
            }
        }
        c.text.push_str(line);
        c.text.push('\n');
    }
    if !c.text.is_empty() {
        chapters.push(c)
    }
    if chapters.is_empty() {
        return Err("没有可读正文".into());
    }
    Ok(chapters)
}
fn entry(zip: &mut Zip, name: &str, limit: u64) -> Result<Vec<u8>> {
    let f = zip
        .by_name(name)
        .map_err(|_| format!("EPUB 缺少文件：{name}"))?;
    let mut out = vec![];
    f.take(limit + 1)
        .read_to_end(&mut out)
        .map_err(|_| "EPUB 解压失败")?;
    if out.len() as u64 > limit {
        return Err("EPUB 解压大小超出限制".into());
    }
    Ok(out)
}
fn resolve(parent: &str, path: &str) -> Result<String> {
    let url = reqwest::Url::parse("https://epub.invalid/")
        .unwrap()
        .join(parent)
        .and_then(|u| u.join(path))
        .map_err(|_| "EPUB 路径错误")?;
    let decoded = percent_encoding::percent_decode_str(url.path()).decode_utf8_lossy();
    Ok(decoded.trim_start_matches('/').to_string())
}
fn epub(bytes: &[u8], book: &mut Book) -> Result<Vec<Chapter>> {
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| "无法打开 EPUB")?;
    let container = decode(&entry(&mut zip, "META-INF/container.xml", 512 * 1024)?);
    let xml = Document::parse(&container).map_err(|_| "EPUB 容器无效")?;
    let root = xml
        .descendants()
        .find(|n| n.has_tag_name("rootfile"))
        .and_then(|n| n.attribute("full-path"))
        .ok_or("缺少 EPUB 书目")?;
    let opf = decode(&entry(&mut zip, root, 4 * 1024 * 1024)?);
    let doc = Document::parse(&opf).map_err(|_| "无法解析 EPUB 书目")?;
    let field = |tag: &str| {
        doc.descendants()
            .find(|n| n.has_tag_name(tag))
            .and_then(|n| n.text())
            .unwrap_or("")
            .trim()
            .to_owned()
    };
    if !field("title").is_empty() {
        book.title = field("title")
    }
    book.author = field("creator");
    book.intro = field("description");
    book.kinds = doc
        .descendants()
        .filter(|n| n.has_tag_name("subject"))
        .filter_map(|n| n.text())
        .map(str::to_owned)
        .collect();
    let cover = doc
        .descendants()
        .find(|n| n.attribute("name") == Some("cover"))
        .and_then(|n| n.attribute("content"));
    let mut manifest = HashMap::new();
    for node in doc.descendants().filter(|n| n.has_tag_name("item")) {
        let (Some(id), Some(href)) = (node.attribute("id"), node.attribute("href")) else {
            continue;
        };
        let name = resolve(root, href)?;
        if cover == Some(id)
            || node
                .attribute("properties")
                .unwrap_or("")
                .contains("cover-image")
            || id == "cover"
        {
            let mime = node.attribute("media-type").unwrap_or("");
            if matches!(mime, "image/jpeg" | "image/png" | "image/webp") {
                if let Ok(image) = entry(&mut zip, &name, 1024 * 1024) {
                    book.cover = format!("data:{mime};base64,{}", STANDARD.encode(image))
                }
            }
        }
        manifest.insert(id, name);
    }
    let mut chapters = vec![];
    let headings = Selector::parse("h1,h2,h3").unwrap();
    let fallback = Selector::parse("title").unwrap();
    let body = Selector::parse("body").unwrap();
    let mut left: u64 = 64 * 1024 * 1024;
    let mut image_budget: u64 = 16 * 1024 * 1024;
    for id in doc
        .descendants()
        .filter(|n| n.has_tag_name("itemref"))
        .filter_map(|n| n.attribute("idref"))
    {
        let name = manifest.get(id).ok_or("EPUB 目录不完整")?;
        let data = entry(&mut zip, name, left.min(8 * 1024 * 1024))?;
        left -= data.len() as u64;
        let page = Html::parse_document(&decode(&data));
        let mut text = String::new();
        let mut images = Vec::new();
        if let Some(body) = page.select(&body).next() {
            for n in body.descendants() {
                if let Some(t) = n.value().as_text() {
                    if !n.ancestors().any(|a| {
                        a.value()
                            .as_element()
                            .is_some_and(|e| matches!(e.name(), "script" | "style" | "noscript"))
                    }) {
                        text.push_str(t)
                    }
                } else if let Some(src) = n
                    .value()
                    .as_element()
                    .filter(|e| e.name() == "img")
                    .and_then(|e| e.attr("src"))
                {
                    // 仅读取压缩包中的位图，正文不向第三方发起请求。
                    if image_budget == 0 || src.contains(':') || src.starts_with("//") {
                        continue;
                    }
                    let Ok(path) = resolve(name, src) else {
                        continue;
                    };
                    let mime = match path
                        .rsplit('.')
                        .next()
                        .unwrap_or("")
                        .to_lowercase()
                        .as_str()
                    {
                        "png" => "png",
                        "jpg" | "jpeg" => "jpeg",
                        "webp" => "webp",
                        "gif" => "gif",
                        _ => continue,
                    };
                    if let Ok(bytes) = entry(&mut zip, &path, image_budget.min(4 * 1024 * 1024)) {
                        image_budget -= bytes.len() as u64;
                        text.push_str(&format!("\n\u{fffc}{}\n", images.len()));
                        images.push(format!(
                            "data:image/{mime};base64,{}",
                            STANDARD.encode(bytes)
                        ));
                    }
                } else if n.value().as_element().is_some_and(|el| {
                    matches!(
                        el.name(),
                        "p" | "br" | "li" | "div" | "h1" | "h2" | "h3" | "section" | "blockquote"
                    )
                }) {
                    text.push('\n');
                }
            }
        }
        let mut lines = text
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .collect::<Vec<_>>();
        if lines.is_empty() {
            continue;
        }
        let title = page
            .select(&headings)
            .chain(page.select(&fallback))
            .filter_map(|e| {
                let s = e.text().collect::<String>();
                (!s.trim().is_empty()).then(|| s.trim().to_owned())
            })
            .next()
            .unwrap_or_else(|| format!("第 {} 节", chapters.len() + 1));
        if lines.len() > 1 && lines[0] == title {
            lines.remove(0);
        }
        chapters.push(Chapter {
            title,
            text: lines.join("\n"),
            images,
        });
    }
    if chapters.is_empty() {
        return Err("没有可读的 EPUB 文本章节".into());
    }
    Ok(chapters)
}
