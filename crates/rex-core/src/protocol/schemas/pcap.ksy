meta:
  id: pcap
  endian: le
seq:
  - id: magic
    type: u4
  - id: version_major
    type: u2
  - id: version_minor
    type: u2
  - id: timezone
    type: s4
  - id: timestamp_accuracy
    type: u4
  - id: snapshot_length
    type: u4
  - id: link_type
    type: u4
  - id: packets
    type: packet
    repeat: eos
types:
  packet:
    seq:
      - id: seconds
        type: u4
      - id: fraction
        type: u4
      - id: captured_length
        type: u4
      - id: wire_length
        type: u4
      - id: data
        size: captured_length
        type:
          switch-on: _root.link_type & 0xffff
          cases:
            1: ethernet
            228: ipv4
            229: ipv6
  ethernet:
    meta:
      endian: be
    seq:
      - id: destination
        size: 6
      - id: source
        size: 6
      - id: ether_type
        type: u2
      - id: vlan_tag
        type: u2
        if: ether_type == 0x8100
      - id: inner_type
        type: u2
        if: ether_type == 0x8100
      - id: payload
        size-eos: true
        type:
          switch-on: 'ether_type == 0x8100 ? inner_type : ether_type'
          cases:
            0x0800: ipv4
            0x86dd: ipv6
            0x0806: arp
  arp:
    meta:
      endian: be
    seq:
      - id: hardware_type
        type: u2
      - id: protocol_type
        type: u2
      - id: hardware_length
        type: u1
      - id: protocol_length
        type: u1
      - id: operation
        type: u2
      - id: sender_hardware
        size: hardware_length
      - id: sender_protocol
        size: protocol_length
      - id: target_hardware
        size: hardware_length
      - id: target_protocol
        size: protocol_length
  ipv4:
    meta:
      endian: be
    seq:
      - id: version
        type: b4
      - id: ihl
        type: b4
      - id: dscp_ecn
        type: u1
      - id: total_length
        type: u2
      - id: identification
        type: u2
      - id: flags_fragment_offset
        type: u2
      - id: ttl
        type: u1
      - id: protocol
        type: u1
      - id: checksum
        type: u2
      - id: source_address
        size: 4
      - id: destination_address
        size: 4
      - id: options
        size: ihl * 4 - 20
      - id: payload
        size: total_length - ihl * 4
        type:
          switch-on: '(flags_fragment_offset & 0x3fff) == 0 ? protocol : -1'
          cases:
            6: tcp
            17: udp
  ipv6:
    meta:
      endian: be
    seq:
      - id: version
        type: b4
      - id: traffic_class
        type: b8
      - id: flow_label
        type: b20
      - id: payload_length
        type: u2
      - id: next_header
        type: u1
      - id: hop_limit
        type: u1
      - id: source_address
        size: 16
      - id: destination_address
        size: 16
      - id: payload
        size: payload_length
        type:
          switch-on: next_header
          cases:
            6: tcp
            17: udp
  tcp:
    meta:
      endian: be
    seq:
      - id: source_port
        type: u2
      - id: destination_port
        type: u2
      - id: sequence_number
        type: u4
      - id: acknowledgment_number
        type: u4
      - id: data_offset
        type: b4
      - id: reserved
        type: b4
      - id: flags
        type: u1
      - id: window_size
        type: u2
      - id: checksum
        type: u2
      - id: urgent_pointer
        type: u2
      - id: options
        size: data_offset * 4 - 20
      - id: data
        size-eos: true
  udp:
    meta:
      endian: be
    seq:
      - id: source_port
        type: u2
      - id: destination_port
        type: u2
      - id: length
        type: u2
      - id: checksum
        type: u2
      - id: data
        size: length - 8
