use crate::ByteBuffer;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Builtin {
    pub name: &'static str,
    pub schema: &'static str,
    pub entry: Option<&'static str>,
}

const NETWORK: &str = include_str!("schemas/pcap.ksy");
const fn network(name: &'static str, entry: Option<&'static str>) -> Builtin {
    Builtin {
        name,
        schema: NETWORK,
        entry,
    }
}

const PCAP: Builtin = network("PCAP (little-endian)", None);
const ETHERNET: Builtin = network("Ethernet", Some("ethernet"));
const IPV4: Builtin = network("IPv4", Some("ipv4"));
const IPV6: Builtin = network("IPv6", Some("ipv6"));
const ARP: Builtin = network("ARP", Some("arp"));
const GIF89A: Builtin = Builtin {
    name: "GIF89a",
    schema: include_str!("schemas/gif89a.ksy"),
    entry: None,
};
const PNG: Builtin = Builtin {
    name: "PNG",
    schema: include_str!("schemas/png.ksy"),
    entry: None,
};
const TLS: Builtin = Builtin {
    name: "TLS records",
    schema: include_str!("schemas/tls.ksy"),
    entry: None,
};

pub const BUILTINS: &[Builtin] = &[
    ETHERNET,
    ARP,
    IPV4,
    IPV6,
    network("TCP", Some("tcp")),
    network("UDP", Some("udp")),
    TLS,
    PCAP,
    PNG,
    GIF89A,
];

/// Only inspect a small prefix. A port number alone isn't a reliable signature.
pub fn detect(buffer: &ByteBuffer) -> Option<Builtin> {
    let mut head = [0; 64];
    let len = buffer.len();
    let n = buffer.copy_range(0, &mut head);
    let data = &head[..n];
    if data.starts_with(b"GIF89a") {
        return Some(GIF89A);
    }
    if data.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some(PNG);
    }
    if data.starts_with(b"\xd4\xc3\xb2\xa1") || data.starts_with(b"\x4d\x3c\xb2\xa1") {
        return Some(PCAP);
    }
    let word = |i: usize| u16::from_be_bytes([head[i], head[i + 1]]) as usize;
    let ipv4 = |i: usize| {
        let header = (head[i] & 15) as usize * 4;
        head[i] >> 4 == 4 && header >= 20 && (header..=len - i).contains(&word(i + 2))
    };
    let ipv6 = |i: usize| head[i] >> 4 == 6 && i + 40 + word(i + 4) <= len;
    let arp = |i: usize| head[i..].starts_with(&[0, 1, 8, 0, 6, 4]) && i + 28 <= len;
    if n >= 14 {
        let offset = if word(12) == 0x8100 { 18 } else { 14 };
        if len >= offset
            && match word(offset - 2) {
                0x0800 => ipv4(offset),
                0x86dd => ipv6(offset),
                0x0806 => arp(offset),
                _ => false,
            }
        {
            return Some(ETHERNET);
        }
    }
    if ipv4(0) && word(2) == len {
        return Some(IPV4);
    }
    if ipv6(0) && word(4) + 40 == len {
        return Some(IPV6);
    }
    if arp(0) {
        return Some(ARP);
    }
    if matches!(data, [20..=24, 3, 0..=3, _, _, ..]) && word(3) + 5 <= len {
        return Some(TLS);
    }
    None
}
