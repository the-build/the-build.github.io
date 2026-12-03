---
title: 'MySQL 8.0 → 9.7.4 한 번에 업그레이드 — Helm 차트로 8.4 LTS 자동 경유'
description: 'MySQL은 8.0에서 9.7로 직행 업그레이드를 막습니다. Helm 차트 initContainer로 8.4 LTS를 자동으로 거쳐 helm upgrade 한 번에 올린 방법과 시험 결과를 정리합니다.'
date: '2026-12-03'
banner:
  src: ''
  alt: ''
  caption: ''
categories: 
  - 'Computer Science'
keywords: 
  - 'MySQL'
  - 'MySQL 9.7'
  - 'MySQL 8.4 LTS'
  - 'Upgrade'
  - 'Helm'
  - 'Kubernetes'
---

**대상** — Kubernetes 위 플랫폼(SECloudit 2.6)의 MySQL 8.0.42 → 9.7.4. **시험 환경** — 로컬 WSL Docker, k3d(Kubernetes 1.35).

---

## 1. 결론

- MySQL 8.0.42 를 **9.7.4 로 올리는 현장 작업은 `helm upgrade` 한 번**이다. 서비스를 미리 내릴 필요는 없다.
- MySQL 은 8.0 → 9.7 직행을 막는다(`MY-014060 Cannot upgrade from 80042 to 90704 ... only allowed from the last LTS release`). 그래서 차트가 내부에서 **8.4 LTS 를 자동으로 거친다**.
- 데이터 보존(148 테이블 건수 동일), 로그인·업무 API, 되돌리기(백업 PVC → `helm rollback`)까지 umbrella 차트 전체로 확인했다.

## 2. 동작 방식 (차트 자동 단계 업그레이드)

```mermaid
flowchart TD
    A["helm upgrade (1회)"] --> B{"데이터 버전?"}
    B -- "8.0" --> C["initContainer: mysql 8.4.13"]
    B -- "8.4" --> F
    B -- "9.x / 신규 설치" --> G
    subgraph init ["initContainer — 데이터가 8.0 일 때만"]
        C --> C1["1) --validate-config 로 my.cnf 검사<br/>오류면 즉시 실패, 데이터 그대로"]
        C1 --> C2["2) 데이터 디렉터리를 백업 PVC<br/>(pre-8.4-hop-*)로 복사"]
        C2 --> C3["3) 8.0 → 8.4 업그레이드"]
        C3 --> C4["4) innodb_fast_shutdown=0 으로 정상 종료"]
    end
    C4 --> F["본 컨테이너: mysql 9.7.4<br/>8.4 → 9.7.4 자동 업그레이드"]
    F --> G["서비스 (Ready)"]
```

- 이미 9.x 이거나 신규 설치면 initContainer 단계를 건너뛴다. 8.4 데이터면 마무리만 한다(멱등).
- 업그레이드 중 DB 를 쓰는 백엔드 서비스들이 DB 를 기다리며 재시작하고, MySQL 이 Ready 가 되면 자동으로 정상화된다.

## 3. 시험 결과

### 3-1. 단계별 (Docker, 데이터 약 210MB)

| 시나리오 | 결과 |
| --- | --- |
| 8.0.42 → 9.7.0 / 9.7.4 직행 | 기동 거부(MY-014060). 거부 후 같은 데이터로 8.0.42 정상 재기동 |
| 8.0.42 → 8.4.13 → 9.7.x 단계 | 성공(8.0→8.4 277초, 8.4→9.7 190초). my.cnf 변경 불필요 |
| 데이터 보존 | 139 테이블(서비스 DB 47 + Keycloak 92), 2,974행 동일 |
| 서비스 | Keycloak 21.1.1·26.8.2, 인증 어댑터, Java 백엔드(Flyway 11.14.1, Connector/J 9.7.0, Hibernate 7.2.25), Go 백엔드(go-sql-driver v1.10.0) 정상 |
| 인증 방식 | mysql_native_password 는 9.x 에서 제거. 미전환 계정은 `ERROR 1524` 로 접속 불가 |
| 되돌리기 | 9.7 데이터로 8.0 기동 불가(Cannot downgrade). 업그레이드 전 데이터 복사본·mysqldump 로만 복원 가능 |

### 3-2. 한 번에 올리는 방법 비교

| 항목 | A. 논리 이전(mysqldump / MySQL Shell) | B. 차트 자동 단계 업그레이드 (채택) |
| --- | --- | --- |
| 현장 작업 | 덤프 → PVC 교체 → 9.7.4 기동 → 적재 → 계정·권한 재생성 | `helm upgrade` 1회 |
| 소요(210MB) | mysqldump 적재 338초, loadDump 191초 | Docker 약 9분, k8s 16분 |
| 데이터 증가 시 | 모든 행을 다시 쓰므로 크기에 비례 | 시스템 테이블 위주, 백업 복사만 크기에 비례 |
| 계정 | 재생성 필요(loadDump 는 native 계정 있으면 중단) | 유지(native 계정은 사전 전환) |
| 되돌리기 | 원본 PV 재연결 | 백업 PVC 복사 후 `helm rollback` |

### 3-3. umbrella 차트 전체 (k3d)

| 경우 | MySQL Ready | 전체 Ready | 재시작 | 데이터 | 로그인·API |
| --- | --- | --- | --- | --- | --- |
| 서비스 그대로 `helm upgrade` (권장) | 415초 | 551초 | Java 백엔드 7, Go 백엔드 2 | 148 테이블 동일 | 200 |
| 서비스 scale 0 후 `helm upgrade` | 551초 | 720초 | 인증 서비스 5, Go 백엔드 7 | 동일 | 200 |
| 되돌리기 2회 | - | 135~266초 | - | 동일 | 200 |

- 서브차트가 `replicas: 1` 고정이라 scale 0 은 `helm upgrade` 가 바로 1 로 되돌린다. 효과가 없고 더 느려 권장 절차에서 뺐다.
- API 확인: Keycloak password grant, 사용자·그룹·내 정보 조회, Helm 저장소·프로젝트 조회(게이트웨이 경유).

## 4. 현장 적용 절차

```mermaid
flowchart LR
    S1["1. 사전<br/>native 계정 → caching_sha2_password<br/>mysql:8.4.13 · 9.7.4 이미지 반입<br/>백업 PVC 용량 확보"] --> S2["2. 직전 백업<br/>mysqldump --databases"]
    S2 --> S3["3. 업그레이드<br/>helm upgrade 1회<br/>MySQL Ready 후 서비스 자동 정상화"]
    S3 --> S4["4. 확인<br/>테이블 건수 · 로그인 · 대표 화면"]
    S4 -. "문제 시" .-> S5["5. 되돌리기<br/>서비스·MySQL 0 → pre-8.4-hop-* 를<br/>데이터 PVC 로 복사 → helm rollback"]
```

1. **사전:** mysql_native_password 계정을 caching_sha2_password 로 전환. 사내 레지스트리에 `mysql:8.4.13`, `mysql:9.7.4` 반입. 백업 PVC 용량(데이터 크기 이상) 확보.
2. **직전 백업:** `mysqldump --databases <서비스DB> keycloak` 별도 보관.
3. **업그레이드:** 단계 업그레이드가 반영된 차트로 `helm upgrade` 1회. MySQL Ready 후 서비스가 자동 정상화되는지 확인.
4. **확인:** 테이블 건수, 로그인, 대표 화면.
5. **되돌리기(필요 시):** 서비스·MySQL 0 → 백업 PVC 의 `pre-8.4-hop-*` 를 데이터 PVC 로 복사 → `helm rollback`.

## 5. 이미지

| 이미지 | digest |
| --- | --- |
| mysql:9.7.4 | `sha256:1f2ca53a9e94ff9f1f313099fa7dc7fb2f72e180ca5b2ef83574031e451bbbf1` (Docker Hub 공식, amd64/arm64) |
| mysql:8.4.13 | `sha256:6b3e6fc06d02143163d231da54d25e9878126ce41b8b906a7491f617390864c9` |

## 6. 남은 것

- 현장 데이터 크기·스토리지(NFS 등)에서의 소요 시간, 비정상 종료된 8.0 데이터에서의 동작, 쓰기 API·화면, CI 연동 기능은 미확인.

## 7. 후기

MySQL 8.0 은 2026년 4월 8.0.46 을 끝으로 지원이 종료됐다([MySQL 8.0 Release Notes](https://dev.mysql.com/doc/relnotes/mysql/8.0/en/)). 어차피 올려야 한다면 중간 버전에서 멈추지 말고 9.7 까지 가자고 정했고, 직행이 막혀 있다는 걸 확인한 뒤로는 8.4 를 거치는 과정을 차트 안에 숨기는 데 대부분의 시간을 썼다. 가장 까다로웠던 건 데이터가 8.0 인지, 8.4 인지, 이미 9.x 인지에 따라 initContainer 가 다르게 움직이되 몇 번을 돌려도 같은 결과가 나오게 만드는 일이었다. 되돌리기는 9.7 데이터로 8.0 을 띄울 수 없다는 사실에서 출발해, 업그레이드 직전에 데이터 디렉터리를 백업 PVC 로 복사해 두는 방식으로 설계했다.

그렇게 올라간 9.7 에서 우리 운영 환경에 의미 있게 본 변화는 이런 것들이다(모두 [9.7.0 릴리스 노트](https://dev.mysql.com/doc/relnotes/mysql/9.7/en/news-9-7-0.html) 기준).

- **cpuset cgroup 인식** — 서버가 cpuset 으로 제한된 CPU 수를 정확히 계산한다. CPU 를 제한해 두는 Kubernetes 파드에서 MySQL 이 스스로 잡는 자원 기준이 실제 할당과 맞아진다.
- **Telemetry 컴포넌트가 Community 에 포함** — 예전엔 Enterprise 전용이던 Telemetry 를 Community 에서도 쓸 수 있다. 별도 익스포터 없이 지표·트레이스를 모니터링 쪽으로 보낼 길이 생겼다.
- **caching_sha2_password 의 PBKDF2 저장 형식** — 클라이언트 수정 없이 더 강한 비밀번호 저장 형식으로 바꿀 수 있다. 이번에 mysql_native_password 계정을 caching_sha2_password 로 전환해야 했던 터라, 그다음 단계가 열려 있다는 점이 반가웠다.
- **Hypergraph Optimizer 가 Community 에 포함** — 세션·쿼리 단위로 켜 볼 수 있어, 무거운 조회를 골라 비교해 볼 수 있다.
- **연속된 LTS 간 Clone 지원(9.7.0 이후)** — 다음 LTS 로 갈 때는 이번처럼 데이터 디렉터리를 다루지 않고 Clone 으로 옮기는 선택지가 생긴다.

다음에 한다면 비정상 종료된 8.0 데이터와 실제 현장 크기의 스토리지에서 먼저 시험해 보고 싶다. 이번에는 깨끗하게 내려간 데이터와 210MB 정도의 시험 데이터로만 확인했기 때문이다.
