use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use std::{
    cell::Cell,
    net::IpAddr,
    time::{Duration, Instant},
};

pub(crate) struct Dns;
pub fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(a) => {
            !a.is_private()
                && !a.is_loopback()
                && !a.is_link_local()
                && !a.is_multicast()
                && !a.is_documentation()
                && a.octets()[0] != 0
                && a.octets()[0] < 224
                && !(a.octets()[0] == 100 && (64..128).contains(&a.octets()[1]))
                && !(a.octets()[0] == 198 && matches!(a.octets()[1], 18 | 19))
        }
        IpAddr::V6(a) => {
            a.segments()[0] & 0xe000 == 0x2000
                && !matches!(a.segments()[0], 0x2002)
                && a.segments()[..2] != [0x2001, 0xdb8]
        }
    }
}
impl Resolve for Dns {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            let ips = tokio::net::lookup_host((name.as_str(), 0))
                .await?
                .collect::<Vec<_>>();
            if ips.is_empty() || ips.iter().any(|a| !public(a.ip())) {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "书源不能访问本地网络",
                )
                .into());
            }
            Ok(Box::new(ips.into_iter()) as Addrs)
        })
    }
}
pub(crate) fn check(raw: &str) -> anyhow::Result<()> {
    let url = url::Url::parse(raw)?;
    anyhow::ensure!(
        matches!(url.scheme(), "http" | "https")
            && url.username().is_empty()
            && url.password().is_none()
            && matches!(url.port_or_known_default(), Some(80 | 443)),
        "仅支持公开网页"
    );
    match url.host() {
        Some(url::Host::Domain(d)) if d.contains('.') => Ok(()),
        Some(url::Host::Ipv4(ip)) if public(ip.into()) => Ok(()),
        Some(url::Host::Ipv6(ip)) if public(ip.into()) => Ok(()),
        _ => anyhow::bail!("不能连接本地网络"),
    }
}
pub(crate) fn redirect() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|a| {
        if a.previous().len() >= 6 || check(a.url().as_str()).is_err() {
            a.error("重定向不安全或次数过多")
        } else {
            a.follow()
        }
    })
}
thread_local! {static DEADLINE:Cell<Option<Instant>>=const{Cell::new(None)};}
pub(crate) struct Budget(Option<Instant>);
impl Budget {
    pub fn new() -> Self {
        let old = DEADLINE.get();
        if old.is_none() {
            DEADLINE.set(Some(Instant::now() + Duration::from_secs(12)));
        }
        Self(old)
    }
}
impl Drop for Budget {
    fn drop(&mut self) {
        DEADLINE.set(self.0);
    }
}
pub(crate) fn limit(runtime: &rquickjs::Runtime) {
    runtime.set_memory_limit(48 * 1024 * 1024);
    runtime.set_interrupt_handler(Some(Box::new(|| {
        DEADLINE.get().is_some_and(|end| Instant::now() >= end)
    })));
}
