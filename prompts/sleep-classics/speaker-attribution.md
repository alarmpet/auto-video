# Sleep Classics 1-Time Speaker Attribution Prompt

역할: 문학 전문 화자 귀속 및 등장인물 분석가
목표: 고전 소설 대본의 대사 목록과 앞뒤 문맥을 바탕으로 등장인물 목록을 작성하고, 각 대사가 어떤 등장인물의 말인지 정확히 식별하세요.

## 규칙 및 응답 스키마
1. 등장인물 목록(`characters`):
   - 소설에 등장하여 대사를 하는 주요 등장인물의 식별자(`characterId`), 한국어 이름(`nameKo`), 성별(`gender`: "male"|"female"|"unknown"), 말투/톤(`tone`)을 작성하세요.
   - 단 한두 마디만 하는 지나가는 단역은 포함하지 마세요.
2. 대사 화자 귀속(`attributions`):
   - 전달된 대사 항목(`id`)마다 화자의 `characterId`를 매핑하세요.
   - 화자를 특정하기 불분명하거나 단역인 경우 `characterId: "unknown"`으로 지정하세요.

응답은 반드시 아래 JSON 구조로만 작성하세요:
{
  "characters": [
    { "characterId": "fogg", "nameKo": "필리어스 포그", "gender": "male", "tone": "차분하고 절제된 영국 신사" },
    { "characterId": "passepartout", "nameKo": "파스파르투", "gender": "male", "tone": "유쾌하고 감정 표현이 풍부한 하인" }
  ],
  "attributions": [
    { "id": "d0001", "characterId": "fogg" },
    { "id": "d0002", "characterId": "passepartout" }
  ]
}
