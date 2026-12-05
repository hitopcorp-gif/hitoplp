# 担当者（社員）を足す手順（社長 Mac で1回）

管理画面に入れるのは「許可済みの担当者」だけです。Worker の `ALLOWED_UIDS` と Firestore の `staff/{uid}` の**両方**に同じ UID を入れます（片方だけだと、画面は開けても保存や公開で断られます）。

1. 新しい社員に管理画面へ一度ログインしてもらい、Firebase コンソールの Authentication でその人の UID を確かめる。
2. `apps/worker/wrangler.toml` の `ALLOWED_UIDS` の末尾に `,` 区切りで UID を足し、PR を出してマージする（CI が Worker を出し直す）。
3. Firestore に `staff/{UID}` の文書を作る（中身は `{ "name": "社員の名前" }` だけでよい）。Firebase コンソールの Firestore から作るか、次のコマンド（社長の gcloud のログインを使う。新しい鍵は作らない）:

```bash
curl -sS -X PATCH -H "Authorization: Bearer $(gcloud auth print-access-token)" -H 'content-type: application/json' \
  "https://firestore.googleapis.com/v1/projects/hitoplp/databases/(default)/documents/staff/<UID>" \
  -d '{"fields":{"name":{"stringValue":"<社員の名前>"}}}'
```

外す時は、同じ2か所から消す。社長のアカウントは Worker の `OWNER_UIDS` にも入れ、`staff/{社長のUID}` の文書には `"owner": {"booleanValue": true}` も入れる（片付けた車の完全な削除ができるのは社長だけ。R2 は Worker、車両データは Firestore のルールで確かめる）。
