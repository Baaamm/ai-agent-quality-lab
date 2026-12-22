# Host hardening with Ansible

A baseline for Debian-family servers (tested: Ubuntu 24.04). One role, `linux_hardening`, two playbooks.

| Playbook | Does |
| --- | --- |
| `playbooks/harden.yml` | Applies the role. Safe to run again; a second run changes nothing. |
| `playbooks/verify.yml` | Read-only audit of the effective state. Fails when a server has drifted. |

## What the role sets

| Area | Controls |
| --- | --- |
| SSH | No root login, no password login, three attempts, short grace time, keep-alive limits, no forwarding, banner, verbose log. Written as a drop-in file that is validated with `sshd -t` before the reload |
| Kernel | Reverse-path filter, no redirects or source routing, martian logging, SYN cookies, address randomization, restricted kernel pointers and `dmesg`, protected links |
| Modules | Rarely used file systems blocked (cramfs, freevxfs, jffs2, hfs, hfsplus) |
| Files | Owner and mode of passwd, group, shadow, gshadow, sshd_config |
| Updates | `unattended-upgrades` with daily run |
| Audit | `auditd` with watch rules for identity files, sudo, SSH and login records |
| sudo | `use_pty` and a sudo log, validated with `visudo -cf` |
| Firewall | nftables, own table `inet hardening` with a default-deny input chain: established traffic, loopback, limited ICMP, IPv6 neighbour discovery and the configured ports. Rules are checked with `nft -c` before they are written and loaded at boot by a small systemd unit. On a KVM host add the libvirt bridges (for example `virbr0`) to `linux_hardening_firewall_trusted_interfaces`, otherwise the host firewall blocks DHCP and DNS for the guests |
| AppArmor | Package and tools installed, service enabled. The distribution profiles stay in enforce mode; verification requires at least one profile in enforce mode |

All values live in `roles/linux_hardening/defaults/main.yml` and can be overridden per group or host.

## Use

```bash
pip install -r requirements.txt
# add servers to inventory/hosts.yml under "hardening"
ansible-playbook playbooks/harden.yml --check --diff   # preview
ansible-playbook playbooks/harden.yml
ansible-playbook playbooks/verify.yml
```

Before you run it on a real host: **password login is switched off and the firewall drops everything except the listed ports** (default: 22). Make sure a key works first, keep your SSH port in `linux_hardening_firewall_tcp_ports`, or set `linux_hardening_ssh_password_authentication: "yes"`. `net.ipv4.ip_forward` is not touched, so Kubernetes nodes keep working.

## How it is tested

- `ansible-lint` with the production profile and a syntax check of both playbooks.
- CI applies the role to a fresh Ubuntu 24.04 runner, applies it again and requires `changed=0`, then runs `verify.yml`.
- The checks look at the effective state (`sshd -T`, `sysctl -n`, `stat`), not at the files the role wrote.

## Limits

- Not a full CIS profile. The firewall covers inbound traffic only: forward and output are not restricted, and the forward chain is left to Docker or Kubernetes. Other nftables tables are not touched.
- AppArmor: the role makes sure it runs and checks the state. It writes no profiles.
- Only Debian-family systems. Other families need other package and service names.
- The auditd service is not started in CI (a hosted runner does not promise kernel audit support). On a real server it is started and enabled.
- The firewall rules and their effect were tested in throw-away network namespaces (allowed port connects, other port is dropped, ping works). The systemd unit and the AppArmor checks run for the first time in CI.
- IPv6 kernel parameters are left out because the module may not be loaded.
