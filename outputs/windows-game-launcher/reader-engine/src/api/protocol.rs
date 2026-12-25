pub(crate) fn registrable_domain_from_host(host: &str) -> String {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    let parts: Vec<&str> = host.split('.').filter(|part| !part.is_empty()).collect();
    if parts.len() < 2 {
        return host;
    }
    // 常见多标签公共后缀。表越长越准, 但**永远不可能完备**, 这是本函数近似的根源。
    const TWO_LABEL_SUFFIXES: &[&str] = &[
        "co.uk", "org.uk", "me.uk", "ac.uk", "gov.uk", "net.uk", "sch.uk",
        "com.cn", "net.cn", "org.cn", "gov.cn", "edu.cn", "ac.cn",
        "com.au", "net.au", "org.au", "edu.au", "gov.au",
        "co.jp", "ne.jp", "or.jp", "ac.jp", "go.jp",
        "co.kr", "or.kr", "ne.kr", "go.kr", "re.kr",
        "com.br", "net.br", "org.br", "gov.br",
        "com.hk", "org.hk", "net.hk", "edu.hk", "gov.hk",
        "com.tw", "org.tw", "net.tw", "edu.tw", "gov.tw",
        "co.in", "net.in", "org.in", "gen.in", "firm.in",
        "co.nz", "net.nz", "org.nz", "govt.nz", "ac.nz",
        "com.sg", "net.sg", "org.sg", "edu.sg", "gov.sg",
        "com.my", "net.my", "org.my", "edu.my", "gov.my",
        "co.id", "or.id", "ac.id", "go.id", "web.id",
        "co.th", "or.th", "ac.th", "go.th", "in.th",
        "co.za", "net.za", "org.za", "gov.za", "ac.za",
        "com.ar", "net.ar", "org.ar", "gov.ar", "edu.ar",
        "com.mx", "net.mx", "org.mx", "gob.mx", "edu.mx",
        "com.tr", "net.tr", "org.tr", "gov.tr", "edu.tr",
        "co.il", "org.il", "net.il", "ac.il", "gov.il",
        "com.ua", "net.ua", "org.ua", "gov.ua", "edu.ua",
        "com.vn", "net.vn", "org.vn", "gov.vn", "edu.vn",
        "co.jp", "com.ph", "com.pk", "com.eg", "com.sa",
        "com.co", "com.pe", "com.ve", "com.uy", "com.ec",
        "co.ke", "co.tz", "co.ug", "co.zw", "co.bw",
    ];
    let suffix = format!("{}.{}", parts[parts.len() - 2], parts[parts.len() - 1]);
    if parts.len() >= 3 && TWO_LABEL_SUFFIXES.contains(&suffix.as_str()) {
        return parts[parts.len() - 3..].join(".");
    }
    parts[parts.len() - 2..].join(".")
}
