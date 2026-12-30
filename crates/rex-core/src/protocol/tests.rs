use super::*;

fn detected(data: Vec<u8>, name: &str) -> Report {
    let buffer = ByteBuffer::from_bytes(data);
    let builtin = detect(&buffer).unwrap();
    assert_eq!(builtin.name, name);
    let report = parse(&buffer, builtin.schema, builtin.entry).unwrap();
    assert_eq!(report.warning, None);
    assert!(report.at(buffer.len()).is_empty());
    report
}

#[test]
fn nested_packet_uses_header_bits_and_transport_lengths() {
    let mut data = vec![0; 14 + 24 + 8 + 3];
    data[12..14].copy_from_slice(&[8, 0]);
    data[14] = 0x46;
    data[17] = 35;
    data[23] = 17;
    data[43] = 11;
    let r = detected(data.clone(), "Ethernet");
    assert_eq!(r.at(14).len(), 2);
    assert_eq!(r.at(14)[1].value, Some(6));
    assert_eq!(r.at(34)[0].range, 34..38);
    assert_eq!(r.at(38)[0].path, "payload.payload.source_port");
    assert_eq!(r.at(46)[0].range, 46..49);
    detected(data[14..].to_vec(), "IPv4");

    let mut pcap = vec![0; 40];
    pcap[..4].copy_from_slice(&[0xd4, 0xc3, 0xb2, 0xa1]);
    pcap[20] = 1;
    pcap[32] = data.len() as u8;
    pcap.extend(data);
    let r = detected(pcap, "PCAP (little-endian)");
    assert_eq!(r.at(86)[0].path, "packets[0].data.payload.payload.data");
}

#[test]
fn bit_ranges_can_share_bytes_and_tcp_options_are_variable() {
    let mut data = vec![0; 40 + 24 + 7];
    data[0] = 0x61;
    data[1] = 0x23;
    data[5] = 31;
    data[6] = 6;
    data[52] = 0x60;
    let r = detected(data, "IPv6");
    assert_eq!(r.at(1).len(), 2);
    assert_eq!(r.at(1)[0].value, Some(0x12));
    assert_eq!(r.at(1)[1].value, Some(0x30000));
    assert_eq!(r.at(60)[0].range, 60..64);
    assert_eq!(r.at(64)[0].range, 64..71);
}

#[test]
fn signatures_and_multiple_records() {
    let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
    png.extend([0; 17]);
    png.extend(b"\0\0\0\0IEND\0\0\0\0");
    let r = detected(png, "PNG");
    assert_eq!(r.at(16)[0].path, "chunks[0].data.width");
    assert_eq!(r.at(41)[0].path, "chunks[1].crc");
    let r = detected(vec![22, 3, 3, 0, 1, 7, 23, 3, 3, 0, 2, 6, 5], "TLS records");
    assert_eq!(r.at(12)[0].range, 11..13);
    let mut arp = vec![0; 28];
    arp[..6].copy_from_slice(&[0, 1, 8, 0, 6, 4]);
    assert_eq!(detected(arp, "ARP").at(26)[0].range, 24..28);
    for n in 0..64 {
        assert!(detect(&ByteBuffer::from_bytes(vec![0; n])).is_none());
    }
}

#[test]
fn custom_ksy_dependencies_and_repeats_on_fragmented_data() {
    let schema = r#"
meta: { id: test, endian: le }
instances:
  count: { value: flags & 3 }
seq:
  - { id: flags, type: u1 }
  - { id: records, type: record, repeat: expr, repeat-expr: count }
  - { id: tail, type: u1, repeat: until, repeat-until: _ == 0 }
  - { id: rest, size-eos: true }
types:
  record:
    seq:
      - { id: length, type: u2 }
      - { id: payload, size: length * 2, if: length > 0 }
      - { id: label, type: strz, encoding: UTF-8 }
"#;
    let mut buffer = ByteBuffer::from_bytes([2, 0, 0, 0, 1, 0, 0, 4, 0, 42]);
    buffer.insert(6, &[9, 8]);
    let report = parse(&buffer, schema, None).unwrap();
    assert_eq!(report.warning, None);
    assert_eq!(report.at(6)[0].path, "records[1].payload");
    assert_eq!(report.at(6)[0].range, 6..8);
    assert_eq!(report.at(10)[0].path, "tail[1]");
    assert_eq!(report.at(11)[0].path, "rest");
}

#[test]
fn invalid_or_truncated_input_stops_at_the_last_complete_field() {
    let b = ByteBuffer::from_bytes([3, 2, 1, 0]);
    assert!(parse(&b, "seq: [[", None).is_err());
    for attr in [
        "size: n * 8",
        "size: n - 4",
        "size: n / 0",
        "type: unknown",
        "size: 0, repeat: eos",
        "type: rec",
        "size: huge",
        "size: 1, type: rec",
        "size: _io.size",
        "size: 'n << 128'",
        "size: cyclic",
    ] {
        let schema = format!(
            "seq:\n  - {{ id: n, type: u1 }}\n  - {{ id: next, {attr} }}\ninstances:\n  cyclic: {{ value: cyclic }}\ntypes:\n  rec:\n    seq:\n      - {{ id: nested, type: rec }}"
        );
        let report = parse(&b, &schema, None).unwrap();
        assert!(report.warning.is_some(), "{attr}");
        assert_eq!(report.fields.len(), 1, "{attr}");
        assert!(report.at(1).is_empty());
    }
}

#[test]
fn sized_substream_cannot_read_into_next_record() {
    let schema = "seq:\n  - { id: block, type: block, size: 2 }\ntypes:\n  block:\n    seq:\n      - { id: size, type: u1 }\n      - { id: bytes, size: size }";
    let b = ByteBuffer::from_bytes([2, 4, 5, 6]);
    let r = parse(&b, schema, None).unwrap();
    assert!(r.warning.unwrap().contains("truncated"));
    assert_eq!(r.fields.len(), 1);
}

#[test]
fn repeated_sizes_can_reference_earlier_records_by_index() {
    let schema = r#"
seq:
  - {id: lengths, type: u1, repeat: expr, repeat-expr: 2}
  - {id: data, size: "lengths[_index]", repeat: expr, repeat-expr: 2}
"#;
    let report = parse(&ByteBuffer::from_bytes([1, 2, 10, 20, 30]), schema, None).unwrap();
    assert_eq!(report.warning, None);
    assert_eq!(report.at(4)[0].range, 3..5);
}

#[test]
fn large_unknown_files_are_not_treated_as_raw_ip() {
    for b in *b"aE" {
        assert!(detect(&ByteBuffer::from_bytes(vec![b; 100_000])).is_none());
    }
}
