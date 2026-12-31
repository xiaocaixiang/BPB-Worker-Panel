|    NAT64 Prefix     |     Location     | Panel fallback |
| :-----------------: | :--------------: | :------------: |
| [2a02:898:146:64::] |    Netherland    |                |
| [2602:fc59:b0:64::] |        USA       |      yes       |
| [2602:fc59:11:64::] |        USA       |      yes       |

BPB Wizard embeds an empty `prefixes` list, so a deployed panel normally has none of its own. In that case the
panel falls back to the two USA prefixes above instead of leaving the NAT64 mode unusable. Put whatever you want
in the panel field - the values you save are written into the deployed script.

Accepted input formats (one per line):

| Format | Example |
| :----: | :-----: |
| Bracketed IPv6 | `[2a02:898:146:64::]` |
| Plain IPv6 | `2a02:898:146:64::` |
| IPv6 with /96 | `64:ff9b::/96` |

The prefix must be a NAT64 /96 prefix, i.e. its last 32 bits must be zero, because the
embedded IPv4 address is written into them. Any valid value is normalized to the bracketed form.
