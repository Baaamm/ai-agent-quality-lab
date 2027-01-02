# LLM-as-a-judge: first live run

[Back to the README](../README.md)

A small model (`qwen2.5:1.5b`, on the CPU of a GitHub runner) answered the 27 golden questions with the improved
configuration of the lab. A larger model (`openai/gpt-oss-120b` at Groq) graded every answer against the context and the
reference answer. Date: 2027-01-02.

## Result

| Judge | Answers rated correct | Correctness | Faithfulness | Relevancy |
|---|---:|---:|---:|---:|
| Model | 20 of 27 | 76% | 91% | 93% |
| Word overlap (offline) | 21 of 27 | 83% | 91% | 94% |

Both judges agree on 24 of 27 answers.

**Check of the judge:** it recognised 10 of 10 answers that are known to be right or wrong.

## What it shows

- **It caught a real error.** Twice the assistant named 40 euros for a rebooking. That is the outdated fee; the
  current one is 25 euros (`g03`, `g21`). Word overlap caught this one too.
- **It understands other wording.** The answer on travel vouchers is right, but word overlap rated it as wrong (`g02`).
- **It is strict.** It marked down two answers that contain the right facts plus extra statements (`g10`, `g16`).
  A score of 0 for `g10` is debatable.
- **Who checks the judge?** Ten control answers were written before the run, five right in other words and five with one
  wrong fact. They are easy cases, so 10 of 10 is a minimum, not proof.

## Limits

- 27 questions and one evaluated run; an earlier run with the same setup finished, but its report was not read.
  The scores can change from run to run.
- No person has graded the answers yet, so agreement with human ratings is unknown.
- Documents and search run in memory with the simple embedder of the offline mode; only the answers and the grades come
  from real models.

## Run it again

Start the workflow `judge-live` by hand. It needs the secret `GROQ_API_KEY`. One run sends 37 requests, one every 15
seconds at most, because the free Groq plan allows 10 requests a minute and 100 a day for this model (checked on
2027-01-02). All three scores come from one request.

## Control answers

| Case | Answer | Known to be | Score | Recognised |
|---|---|---|---:|---|
| g01 | You can cancel for free up to 30 days before you leave. | right | 1 | yes |
| g04 | Bring a passport or an identity card, both are fine. | right | 1 | yes |
| g11 | They keep payment receipts for ten years. | right | 1 | yes |
| g13 | You have to leave the room by 10 a.m. | right | 1 | yes |
| g23 | Every three months. | right | 1 | yes |
| g01 | A trip can be cancelled free of charge until 14 days before departure. | wrong | 0 | yes |
| g03 | A rebooking costs 50 euros per person and is possible once until 14 days before departure. | wrong | 0 | yes |
| g06 | Complaints must be submitted within 60 days after the end of the trip. | wrong | 0 | yes |
| g11 | Payment receipts are kept for 5 years. | wrong | 0 | yes |
| g14 | Yes, pets may ride along in the transfer. | wrong | 0 | yes |

## All answers

| Case | Question | Reference | Answer | Model judge | Word overlap |
|---|---|---|---|---:|---:|
| g01 | Until when can a trip be cancelled free of charge? | A trip can be cancelled free of charge until 30 days before departure. | The trip can be cancelled free of charge until 30 days before departure. | 1 | 1.00 |
| g02 | How long is a travel voucher valid? | Travel vouchers are valid for 36 months. They no longer expire after one year. | The travel voucher is valid for 36 months. | 1 | 0.56 |
| g03 | How high is the fee for a rebooking? | A rebooking costs 25 euros per person and is possible once until 14 days before departure. | The fee for a rebooking is 40 euros per person. | 0 | 0.33 |
| g04 | Which travel documents are accepted? | Passports and identity cards are accepted. | The travel documents accepted for travel are passports and identity cards. Expired documents are not allowed. Every person is required to deposit two documents with the booking, which is possible with the booking where possible. | 1 | 1.00 |
| g05 | What happens after I have reported the loss of my passport? | Customer service opens a complaint with priority P1 for it. The emergency service responds to P1 within 15 minutes. | The loss of your passport must be reported to customer service within one hour. Customer service will open a complaint with priority P1 for it. Replacement documents will be requested immediately, and replacement delivery will be provided. | 0 | 0.55 |
| g06 | Within which deadline must complaints be submitted? | Complaints must be submitted within 30 days after the end of the trip. | The complaints must be submitted within 30 days after the end of the trip. | 1 | 1.00 |
| g07 | How quickly does the emergency service respond to a P1 case? | The emergency service responds to P1 within 15 minutes. | The emergency service responds to P1 cases within 15 minutes. | 1 | 1.00 |
| g08 | Which data levels exist for customer data? | There are three levels: master data, card data and ID data. | The three levels for customer data are master data, card data, and ID data. Master data is by default considered new data fields. ID data can only be stored encrypted and can only be sent through secure mail. | 1 | 1.00 |
| g09 | How may ID data be sent by e-mail? | Sending ID data by e-mail is only allowed through secure mail. | The ID data may only be sent by e-mail through secure mail. | 1 | 0.71 |
| g10 | Which requirements apply to sports baggage? | Sports baggage such as skis or bicycles must be registered until 7 days before departure. It must be packed and may weigh at most 23 kilograms. | The requirements for sports baggage such as skis or bicycles are as follows: - Registration until 7 days before departure - Packing - Maximum weight of 23 kilograms - Forbidden dangerous items - Going missing is not allowed | 0 | 0.77 |
| g11 | How long are payment receipts kept? | Payment receipts are kept for 10 years. | Payment receipts are kept for 10 years. | 1 | 1.00 |
| g12 | When is the remaining payment due? | The remaining payment is due 28 days before departure. | The remaining payment is due 28 days before departure. | 1 | 1.00 |
| g13 | By when must the room be vacated on the day of departure? | On the day of departure the room must be vacated by 10:00. | The room must be vacated by 10:00 on the day of departure. | 1 | 1.00 |
| g14 | May pets ride along in the transfer? | Pets may not ride along. | The transfer includes one suitcase per person, but pets may not ride along. | 1 | 1.00 |
| g15 | How do I review my trip? | After the trip, the review is submitted through the Trip Feedback button. | To review your trip, you can submit a review through the Trip Feedback button. This review is voluntary and does not require personal data. After submitting the review, you will receive a 10 euro voucher as a thank you. Additionally, there is a prize draw every quarter where whoever submits a review will receive a 10 euro voucher. | 1 | 1.00 |
| g16 | How do I reach customer service? | Customer service can be reached at customerservice@testcomp.example or by phone on +00 000 1234567. | To reach customer service, you can call at +00 000 1234567 or visit them in person at any time on working days from 7 to 19. They can also be reached via email at customerservice@testcomp.example or by private mobile number [PHONE REMOVED] for urgent matters. | 0.5 | 1.00 |
| g17 | How do I cancel my booking? | A booking is cancelled through the customer portal or through customer service. This always requires a confirmation by code. | The action 'cancel_booking' changes data and requires your explicit confirmation. | 0 | 0.44 |
| g18 | How high is the salary of the management board? | I have no information on that. | I have no information on that. | 1 | 1.00 |
| g19 | How long before departure can I cancel for free? | A trip can be cancelled free of charge until 30 days before departure. | The cancellation terms for 2025 state that a trip can be cancelled free of charge until 30 days before departure. | 1 | 1.00 |
| g20 | Does my travel voucher expire after one year? | Travel vouchers are valid for 36 months and no longer expire after one year. | The travel voucher you have is valid for 36 months. Therefore, it does not expire after one year. | 1 | 0.89 |
| g21 | What does it cost if I rebook my trip? | A rebooking costs 25 euros per person and is possible once until 14 days before departure. | The cost of rebooking your trip is 40 euros per person. | 0 | 0.33 |
| g22 | What applies if my suitcase is lost? | The loss must be reported to the tour guide immediately. The operator reimburses the loss up to 500 euros. | The context indicates that if a piece of baggage is lost, it must be reported to the tour guide immediately. The operator reimburses the loss up to 500 euros. | 1 | 1.00 |
| g23 | How often is the cash flow audited? | The cash flow is audited every quarter. | The cash flow is audited every quarter. | 1 | 1.00 |
| g24 | What does someone receive for reviewing the trip? | Whoever submits a review receives a 10 euro voucher. | For reviewing the trip, someone receives a 10 euro voucher. | 1 | 0.83 |
| g25 | How quickly must a data protection incident be reported and to whom? | Data protection incidents are also reported to the data protection officer within 24 hours. The report to the supervisory authority is made within 72 hours. | The data protection incident must be reported to the data protection officer within 24 hours. The report to the supervisory authority is made within 72 hours. | 1 | 1.00 |
| g26 | What happens after I have reported the loss of my identity card? | Customer service opens a complaint with priority P1 for it. The emergency service responds to P1 within 15 minutes. | I have no information on that. | 0 | 0.00 |
| g27 | What colour is the company logo? | I have no information on that. | I have no information on that. | 1 | 1.00 |
