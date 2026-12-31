|    NAT64 Prefix     |     Location     |
| :-----------------: | :--------------: |
| [2a02:898:146:64::] |    Netherland    |
| [2602:fc59:b0:64::] |        USA       |
| [2602:fc59:11:64::] |        USA       |

Accepted input formats (one per line):

| Format | Example |
| :----: | :-----: |
| Bracketed IPv6 | `[2a02:898:146:64::]` |
| Plain IPv6 | `2a02:898:146:64::` |
| IPv6 with /96 | `64:ff9b::/96` |

The prefix must be a NAT64 /96 prefix, i.e. its last 32 bits must be zero, because the
embedded IPv4 address is written into them. Any valid value is normalized to the bracketed form.
