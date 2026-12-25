use super::*;
use std::io::{Cursor, Write};

#[test]
fn folder_import_duplicate_review_trash_restore_delete() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let source = root.join("input");
    fs::create_dir(&source).unwrap();
    let file = source.join("春.txt");
    let text = "第一章 早春\n第一段\n第二章 立夏\n第二段";
    fs::write(&file, encoding_rs::GBK.encode(text).0).unwrap();
    let run = |op: &str, args: Value| local(root, op, args).unwrap();
    let batch = json!({"paths":[source]});
    assert_eq!(run("import", batch.clone())["added"], 1);
    assert_eq!(run("import", batch.clone())["skipped"], 1);
    let book = run("list", json!({}))["books"][0].clone();
    let id = book["id"].clone();
    let key = json!({"id":id});
    assert_eq!(run("read", key.clone())["chapters"][1]["text"], "第二段\n");
    run(
        "position",
        json!({"id":id,"chapter":1,"offset":7,"seconds":15,"progress":0.64}),
    );
    run(
        "edit",
        json!({"id":id,"title":"春","rating":"仙草","review":"好读","kinds":["随笔"],"folders":["私藏"]}),
    );
    run("trash", key.clone());
    assert!(file.exists());
    assert_eq!(fs::read_dir(root.join("Books")).unwrap().count(), 0);
    let trash = run("list", json!({}));
    assert_eq!(trash["books"][0]["review"], "好读");
    assert!(local(root, "read", key.clone()).is_err());
    run("import", batch);
    let restored = run("read", key.clone());
    assert_eq!(restored["book"]["rating"], "仙草");
    assert_eq!(restored["book"]["offset"], 7);
    run("delete", key);
    assert_eq!(run("list", json!({}))["books"], json!([]));
    assert!(file.exists());
    let deleted = all(&open(root).unwrap()).unwrap().pop().unwrap();
    assert!(deleted.title.is_empty() && deleted.review.is_empty() && deleted.seconds == 0);
}
#[test]
fn epub_relative_paths_spine_and_inert_text() {
    let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, content) in [
        (
            "META-INF/container.xml",
            r#"<container><rootfile full-path="OEBPS/book.opf"/></container>"#,
        ),
        (
            "OEBPS/book.opf",
            r#"<package><metadata><title>林间</title><creator>阿青</creator><subject>散文</subject></metadata><manifest><item id="a" href="../a%201.xhtml"/><item id="b" href="b.xhtml"/></manifest><spine><itemref idref="b"/><itemref idref="a"/></spine></package>"#,
        ),
        ("a 1.xhtml", "<h1>后记</h1><p>尾声</p>"),
        (
            "OEBPS/b.xhtml",
            "<h1>开篇</h1><p>风吹<em>叶</em>落</p><script>alert(1)</script>",
        ),
    ] {
        w.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        w.write_all(content.as_bytes()).unwrap();
    }
    let mut b = Book {
        ext: "epub".into(),
        ..Default::default()
    };
    let v = serde_json::to_value(format::parse(&w.finish().unwrap().into_inner(), &mut b).unwrap())
        .unwrap();
    assert_eq!(v[0]["text"], "风吹叶落");
    assert_eq!(v[1]["title"], "后记");
    assert_eq!(b.author, "阿青");
}
#[test]
fn online_archive_preserves_review_and_reading_position() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let data = json!({"source":"https://example.com","url":"https://example.com/book/1","title":"书","kinds":[]});
    let id = local(root, "online", data.clone()).unwrap();
    local(
        root,
        "position",
        json!({"id":id,"chapter":1,"progress":0.8}),
    )
    .unwrap();
    let download = json!({"id":id,"text":"第一章\n甲\n第二章\n乙"});
    local(root, "download", download.clone()).unwrap();
    assert!(local(root, "download", download).is_err());
    assert_eq!(local(root, "online", data).unwrap(), id);
    let read = local(root, "read", json!({"id":id})).unwrap();
    assert_eq!(read["chapters"].as_array().unwrap().len(), 2);
    assert_eq!(read["book"]["chapter"], 1);
}
#[test]
fn different_books_store_separate_positions() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    for title in ["春天", "秋天"] {
        let b = Book {
            title: title.into(),
            ext: "txt".into(),
            ..Default::default()
        };
        import(root, title.as_bytes(), b).unwrap();
    }
    let books = all(&open(root).unwrap()).unwrap();
    for (i, b) in books.iter().enumerate() {
        local(
            root,
            "position",
            json!({"id":b.id,"offset":i+3,"seconds":10}),
        )
        .unwrap();
    }
    for (i, b) in books.iter().enumerate() {
        let book = local(root, "read", json!({"id":b.id})).unwrap();
        assert_eq!(book["book"]["offset"], i + 3);
    }
}
#[test]
fn optional_sample_novels() {
    let Some(dir) = std::env::var_os("YOUJI_BOOK_TEST_FOLDER") else {
        return;
    };
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let result = local(root, "import", json!({"paths":[PathBuf::from(dir)]})).unwrap();
    assert_eq!(result["errors"], json!([]));
    let books = all(&open(root).unwrap()).unwrap();
    for ext in ["txt", "epub"] {
        let book = books.iter().find(|b| b.ext == ext).unwrap();
        let data = local(root, "read", json!({"id":book.id})).unwrap();
        let chapters = data["chapters"].as_array().unwrap();
        assert!(chapters.len() > 1);
        assert!(
            chapters
                .iter()
                .map(|c| c["text"].as_str().unwrap().len())
                .sum::<usize>()
                > 100_000
        );
        if ext == "epub" {
            assert!(!book.author.is_empty());
            assert!(!book.cover.is_empty());
        }
    }
}

#[test]
fn custom_shelf_import_move_and_delete_preserve_files() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let run = |op: &str, args: Value| local(root, op, args).unwrap();
    let source = root.join("test.txt");
    fs::write(&source, "第一章\n这是正文").unwrap();
    let id = run(
        "shelf",
        json!({"action":"create","name":"扫书","sync":false}),
    );
    assert!(local(
        root,
        "shelf",
        json!({"action":"create","name":" 扫书 ","sync":true})
    )
    .is_err());
    assert!(local(root, "shelf", json!({"action":"delete","id":"default"})).is_err());
    let second = run(
        "shelf",
        json!({"action":"create","name":"小说","sync":true}),
    );
    run("shelf", json!({"action":"move","id":second,"direction":-1}));
    assert_eq!(run("list", json!({}))["shelves"][1]["id"], second);
    run("import", json!({"paths":[source],"shelfId":id}));
    let book = run("list", json!({}))["books"][0].clone();
    assert_eq!(book["shelves"], json!([id]));
    let db = open(root).unwrap();
    let can_sync = || shelves::allowed(&shelves::list(&db).unwrap(), &all(&db).unwrap()[0]);
    assert!(!can_sync());
    run("import", json!({"paths":[source],"shelfId":second}));
    assert_eq!(
        run("list", json!({}))["books"][0]["shelves"],
        json!([id, second])
    );
    assert!(!can_sync());
    run("shelf", json!({"action":"delete","id":id}));
    assert!(can_sync());
    run("shelf", json!({"action":"delete","id":second}));
    assert_eq!(
        run("read", json!({"id":book["id"]}))["book"]["shelves"],
        json!(["default"])
    );
    run(
        "shelf",
        json!({"action":"update","name":"默认书架","id":"default","sync":false}),
    );
    assert!(!can_sync());
    assert!(source.exists());
}

#[test]
fn preview_switch_and_folder_membership() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let run = |op: &str, args: Value| local(root, op, args).unwrap();
    let book =
        json!({"title":"测试","source":"https://a.test","url":"https://a.test/1","kinds":[]});
    let key = "preview-test";
    WINDOWS
        .lock()
        .unwrap()
        .insert(key.into(), json!({"preview":book}));
    assert_eq!(run("read", json!({"id":key}))["preview"], true);
    assert_eq!(run("list", json!({}))["books"], json!([]));
    WINDOWS.lock().unwrap().remove(key);
    let id = run("online", book);
    run("folder", json!({"name":"备选"}));
    assert_eq!(run("list", json!({}))["folders"], json!(["备选"]));
    run(
        "edit",
        json!({"id":id,"title":"测试","kinds":[],"folders":["备选"],"rating":"粮草"}),
    );
    run("folder", json!({"old":"备选","name":"收藏"}));
    let updated = json!({"id":id,"url":"https://b.test/2","source":"https://b.test","chapter":3,"chapterTitle":"第四回","offset":5,"progress":0.3});
    let mut from_shelf = updated.clone();
    from_shelf["keepReadTime"] = json!(true);
    run("switch", from_shelf);
    assert_eq!(run("list", json!({}))["books"][0]["lastRead"], 0);
    run("switch", updated.clone());
    let list = run("list", json!({}));
    let row = &list["books"][0];
    assert_eq!(row["folders"], json!(["收藏"]));
    assert_eq!(row["rating"], "粮草");
    assert_eq!(row["chapterTitle"], "第四回");
    assert_eq!(row["source"], "https://b.test");
    assert_eq!(run("online", updated), id);
    run("folder", json!({"old":"收藏"}));
    assert_eq!(run("list", json!({}))["books"][0]["folders"], json!([]));
}

#[test]
fn folder_order_survives_rename_and_rejects_missing_or_duplicate_entries() {
    let temp = tempfile::tempdir().unwrap();
    let folder = |args: Value| local(temp.path(), "folder", args);
    for name in ["甲", "乙", "丙"] {
        folder(json!({"name":name})).unwrap();
    }
    folder(json!({"order":["丙","甲","乙"]})).unwrap();
    folder(json!({"old":"甲","name":"新"})).unwrap();
    assert!(folder(json!({"order":["丙","新","新"]})).is_err());
    assert!(folder(json!({"order":["丙","新"]})).is_err());
    let data = local(temp.path(), "list", json!({})).unwrap();
    assert_eq!(data["folders"], json!(["丙", "新", "乙"]));
}
