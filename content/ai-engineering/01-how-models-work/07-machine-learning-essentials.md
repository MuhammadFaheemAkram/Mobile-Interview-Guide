---
title: Machine Learning Essentials for AI Engineers
summary: "The classic machine learning ideas that every AI interview expects: training and test data, leakage, overfitting, precision and recall, and when a tiny model beats an LLM."
level: core
tags: [ai, machine-learning, metrics, scikit-learn]
checked: 2026-12-23
---

## Overview

You can build AI features for years without training a model. So why learn classic machine learning?

- Interviewers ask. "Explain precision and recall" and "what is overfitting?" are standard questions.
- You need the same ideas to **test** features built on large language models (LLMs).
- Sometimes a small model that costs almost nothing per request beats an LLM, and a senior engineer should notice that.

**Machine learning** means: instead of writing the rules, you show the computer examples and let it find the rules. A delivery company has 5,000 old messages, each marked by staff as "where is my parcel", "damaged" or "change address". A model learns from them and marks new messages by itself.

This topic gives you the vocabulary and the reasoning, with little maths. Every example runs on a laptop in seconds.

## How it works under the hood

### Features, labels and a model

| Word | Meaning | In the delivery example |
| --- | --- | --- |
| Example | One row of data | One message |
| Feature | An input value the model can use | The words, the hour, the country |
| Label | The correct answer | "damaged" |
| Model | A function with adjustable numbers | Text in, category out |
| Training | Adjusting the numbers to fit examples | Learning from 5,000 messages |
| Inference | Using the trained model | Marking today's messages |

The adjustable numbers are called **parameters** or **weights**. A small text classifier has a few thousand, a large language model has billions.

### Three ways to learn

- **Supervised learning:** every example has a label. If the label is a category, it is **classification** (spam or not). If it is a number, it is **regression** (delivery time in minutes).
- **Unsupervised learning:** no labels. The model looks for structure, for example **clustering**: groups of similar complaints that nobody has named yet.
- **Reinforcement learning:** the model tries actions and gets a reward. It is used to train reasoning in LLMs.

And an LLM itself? Its first training phase is **self-supervised**: the label is simply the next token of the text, so nobody has to mark anything by hand.

### Loss and gradient descent

How does training find good numbers? It needs two things.

**Loss** is a number that says how wrong the model is. Zero is perfect.

**Gradient descent** reduces it step by step. Imagine that you stand on a hill in fog and want to reach the valley. You feel which direction goes down, take a small step, and repeat. The slope is the **gradient**. The step size is the **learning rate**.

Here is the complete idea, with one weight. The true rule is "delivery takes 3 minutes per kilometre", and the model must discover the 3:

```python
kilometres = [1, 2, 4, 5]
minutes = [3, 6, 12, 15]

weight, learning_rate = 0.0, 0.02
for step in range(1, 31):
    errors = [weight * x - y for x, y in zip(kilometres, minutes)]
    loss = sum(e * e for e in errors) / len(errors)
    gradient = sum(2 * e * x for e, x in zip(errors, kilometres)) / len(errors)
    if step in (1, 2, 5, 30):
        print(f"step {step:>2}: weight {weight:.3f}, loss {loss:.3f}")
    weight -= learning_rate * gradient
```

```text
step  1: weight 0.000, loss 103.500
step  2: weight 1.380, loss 30.181
step  5: weight 2.745, loss 0.748
step 30: weight 3.000, loss 0.000
```

A learning rate that is too small makes training endless. One that is too large jumps over the valley, and the loss grows. A neural network does the same with billions of weights at once.

### Three piles of data

A student who sees the exam questions before the exam gets a great mark that proves nothing. So we split the data:

```mermaid
flowchart TD
  A["All labelled data"] --> B["Training set: the model learns"]
  A --> C["Validation set: you choose settings"]
  A --> D["Test set: used once, at the end"]
```

- **Training set**, often 60 to 80%: the model adjusts its weights on it.
- **Validation set**: you compare versions and settings on it. In prompt work this is your development set.
- **Test set**: one honest measurement before release. If you look at it and then change something, it has become a validation set.

### Overfitting and underfitting

**Overfitting** means that the model memorised the training examples, including their noise, instead of the general pattern. **Underfitting** means that it is too simple to catch the pattern at all.

A decision tree shows it well, because you can choose how deep it may grow. In this invented data, about 15% of the labels are random noise:

```python
from sklearn.datasets import make_classification
from sklearn.model_selection import train_test_split
from sklearn.tree import DecisionTreeClassifier

X, y = make_classification(n_samples=600, n_features=8, n_informative=3,
                           flip_y=0.15, random_state=1)
X_train, X_val, y_train, y_val = train_test_split(
    X, y, test_size=0.4, stratify=y, random_state=1)

for depth in (1, 3, 10, None):
    tree = DecisionTreeClassifier(max_depth=depth, random_state=1)
    tree.fit(X_train, y_train)
    print(f"depth {depth or 'free':<5} training {tree.score(X_train, y_train):.0%}"
          f"   validation {tree.score(X_val, y_val):.0%}")
```

```text
depth 1     training 77%   validation 80%
depth 3     training 83%   validation 77%
depth 10    training 98%   validation 68%
depth free  training 100%   validation 69%
```

The free tree is perfect on data it has seen and much worse on new data. **The gap between the two numbers is the sign of overfitting.** Cures: more data, a simpler model, fewer features, or stopping the training earlier.

> [!NOTE]
> **Coming from mobile or backend:** you overfit prompts too. If you change a prompt until ten favourite examples pass, you have "trained" on those ten. Keep cases that you don't look at while editing.

### Leakage: the silent mistake

**Leakage** means that information from the test set, or from the future, slipped into training. The results look wonderful, then production is a disappointment. Common forms:

- The same or nearly the same example is in both piles.
- One customer's messages are in both piles, so the model recognises the customer.
- A feature that exists only after the event, such as `refund_date` for predicting a refund.
- Preparing the data, for example building the vocabulary, on everything before the split.

The second code example below shows leakage turning 67% into 100%.

### Precision, recall and the confusion matrix

Suppose a shop has 1,000 returns, and 50 are fraud. A model that always says "honest" is right 95% of the time and catches nobody. So **accuracy** (the share of correct answers) misleads when one class is rare. This is called **class imbalance**.

Count four cases instead. This table is the **confusion matrix**. "Positive" means the thing you look for, here fraud:

| | Model says fraud | Model says honest |
| --- | --- | --- |
| **Really fraud** | true positive: 40 | false negative: 10 |
| **Really honest** | false positive: 60 | true negative: 890 |

From these four numbers:

- **Precision** = 40 / (40 + 60) = 40%. When the alarm rings, how often is it right?
- **Recall** = 40 / (40 + 10) = 80%. Of all real fraud, how much did we find?
- **F1** combines both into one number, and is low if either is low. Here it is 53%.

A memory aid: **precision looks at your alarms, recall looks at the real cases.**

Which one matters more? It depends on which mistake hurts:

| Task | Worse mistake | Favour |
| --- | --- | --- |
| Finding urgent messages at a clinic | Missing an urgent one | Recall |
| Blocking a customer account automatically | Blocking an honest person | Precision |
| Search results for a chatbot | Missing the right document | Recall first, then precision |

### The threshold is a business decision

Most classifiers don't return "fraud". They return a score, such as 0.31. You choose the **threshold** above which the alarm rings. A lower threshold finds more fraud (recall up) and raises more false alarms (precision down). You can't avoid the trade, but you can choose the point. The first code example shows it.

> [!SENIOR]
> Ask what each mistake costs and choose the threshold from that. If a missed fraud costs $80 and a manual check costs $4, up to 20 checks per fraud found are worth it. The sentence "we accept 50% precision because a check is cheap" shows more seniority than any formula.

### Classic model or LLM?

| | Small classic model | LLM |
| --- | --- | --- |
| Labelled examples needed | Hundreds or more | None to a few |
| Time to first version | Days, mostly labelling | An hour |
| Cost per request | Almost nothing | Per token |
| Response time | Under a few milliseconds | Often a second or more |
| New wording, other languages | Weak without examples | Strong |
| Numbers in tables | Strong (tree models) | Weak |
| Same input, same output | Yes | Not guaranteed |

A good path for many products: start with an LLM, because it needs no labels. Store the inputs and the corrected results. When the volume is high and the categories are stable, train a small model on that data. Let it answer the clear cases and send unclear ones to the LLM.

## Code examples

### Precision, recall and the threshold

We invent 4,000 returns with 5% fraud, train a **logistic regression** (a simple model that adds up weighted features and turns the sum into a score between 0 and 1) and move the threshold.

```python
from sklearn.datasets import make_classification
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import train_test_split

X, y = make_classification(n_samples=4000, n_features=6, n_informative=4,
                           n_redundant=0, weights=[0.95], flip_y=0,
                           class_sep=1.2, random_state=11)
X_train, X_test, y_train, y_test = train_test_split(
    X, y, test_size=0.5, stratify=y, random_state=1)
model = LogisticRegression().fit(X_train, y_train)
scores = model.predict_proba(X_test)[:, 1]          # score for "fraud"
print(f"{len(y_test)} returns, {y_test.sum()} are fraud")
print(f"always saying 'honest' is {1 - y_test.mean():.0%} accurate")
```

```text
2000 returns, 100 are fraud
always saying 'honest' is 95% accurate
```

```python
def confusion(actual, predicted):
    pairs = list(zip(actual, predicted))
    tp = sum(a == 1 and p == 1 for a, p in pairs)
    fp = sum(a == 0 and p == 1 for a, p in pairs)
    fn = sum(a == 1 and p == 0 for a, p in pairs)
    return tp, fp, fn

print("threshold  alarms  precision  recall   F1")
for threshold in (0.1, 0.3, 0.5, 0.8):
    tp, fp, fn = confusion(y_test, scores >= threshold)
    precision, recall = tp / (tp + fp), tp / (tp + fn)
    f1 = 2 * precision * recall / (precision + recall)
    print(f"{threshold:>9}  {tp + fp:>6}  {precision:>9.0%}  {recall:>6.0%}  {f1:.0%}")
```

```text
threshold  alarms  precision  recall   F1
      0.1     161        50%     81%  62%
      0.3      88        82%     72%  77%
      0.5      70        91%     64%  75%
      0.8      56        98%     55%  71%
```

The model is the same in every row. Only the threshold moved. 0.5 is a default, not a law: here 0.3 finds more fraud than 0.5 and has the best F1. (If a threshold raises no alarm at all, `tp + fp` is zero, so real code must handle that case.) Choose the threshold on validation data. This short example uses one held-out set for both, which is fine for learning but not for a release.

### A text classifier, and a leak

Now the delivery messages. `TfidfVectorizer` turns text into numbers: each word becomes a feature, and rare words weigh more than common ones. We build 90 messages from 18 wordings and 5 nouns. `alpha` sets how strongly large weights are punished. It needs scikit-learn 1.10. Older versions use `C`, which is 1 divided by `alpha`.

```python
import random
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline

NOUNS = ["parcel", "package", "order", "box", "delivery"]
WORDINGS = {
    "where": ["where is my {}", "when will my {} arrive", "track my {} please",
              "my {} has not arrived yet", "when will i get the {}",
              "any news about my {}"],
    "damaged": ["my {} arrived broken", "the {} is damaged",
                "the {} came with a crack", "my {} was wet and torn",
                "the {} came damaged and open", "someone opened my {}"],
    "change": ["change the address of my {}", "send my {} to another street",
               "i moved, new address for the {}", "can the {} go to my office",
               "send the {} to my work address", "leave the {} with a neighbour"],
}
rows = [(wording.format(noun), label, number)
        for label, wordings in WORDINGS.items()
        for number, wording in enumerate(wordings) for noun in NOUNS]
```

We split in two ways. First at random. Then by wording, so that the test contains only sentences whose pattern the model has never seen:

```python
def accuracy(train, test) -> float:
    model = make_pipeline(TfidfVectorizer(), LogisticRegression(alpha=0.1))
    model.fit([text for text, _, _ in train], [label for _, label, _ in train])
    guesses = model.predict([text for text, _, _ in test])
    return sum(g == label for g, (_, label, _) in zip(guesses, test)) / len(test)

shuffled = rows[:]
random.Random(1).shuffle(shuffled)
print(f"random split:     {accuracy(shuffled[:60], shuffled[60:]):.0%}")

known = [row for row in rows if row[2] < 4]
unseen = [row for row in rows if row[2] >= 4]
print(f"new wordings:     {accuracy(known, unseen):.0%}")
```

```text
random split:     100%
new wordings:     67%
```

Both numbers come from the same model and the same data. The first is an illusion: "where is my parcel" was in training and "where is my box" in the test. The second shows what happens when customers find their own words. With such a tiny data set the exact numbers mean little, but this kind of gap appears in many real projects.

This is where an LLM is strong: it has already read "leave it with a neighbour" in many forms.

### Comparing two solutions fairly

To compare a classic model with an LLM, hide both behind the same function: a list of texts goes in, a list of labels comes out. Then measure quality and cost on the same unseen cases. A simple fake plays the LLM here. The harness is the point.

```python
from collections.abc import Callable

Predict = Callable[[list[str]], list[str]]

def compare(name: str, predict: Predict, test, dollars_per_item: float) -> None:
    guesses = predict([text for text, _, _ in test])
    right = sum(g == label for g, (_, label, _) in zip(guesses, test))
    monthly = 100_000 * dollars_per_item
    print(f"{name:<8} {right}/{len(test)} correct, ${monthly:,.2f} per 100,000 items")

def fake_llm(texts: list[str]) -> list[str]:        # replace with a real call
    damage = ("broken", "damaged", "crack", "torn", "crushed", "opened")
    asks = ("where", "when", "track", "arrived", "news")
    return ["damaged" if any(w in t for w in damage)
            else "where" if any(w in t for w in asks) else "change" for t in texts]

classic = make_pipeline(TfidfVectorizer(), LogisticRegression(alpha=0.1))
classic.fit([text for text, _, _ in known], [label for _, label, _ in known])

llm_cost = 250 * 1 / 1e6 + 10 * 5 / 1e6             # suppose $1 in, $5 out per 1M
compare("classic", lambda texts: list(classic.predict(texts)), unseen, 0)
compare("fake LLM", fake_llm, unseen, llm_cost)
```

```text
classic  20/30 correct, $0.00 per 100,000 items
fake LLM 30/30 correct, $30.00 per 100,000 items
```

Ignore the perfect score of the fake: its keywords were written for these sentences. The cost line is realistic, though. At $30 per 100,000 messages, the price of the LLM is rarely the problem for a small company. Labelling 5,000 messages by hand costs more. At 50 million messages per month, or with a limit of ten milliseconds, the answer changes.

## Pitfalls and interview traps

> [!TRAP]
> **Quoting accuracy for a rare event.** "Our fraud model is 95% accurate" may describe a model that finds nothing. Ask for the share of the rare class, then for precision and recall.

> [!TRAP]
> **Mixing up precision and recall under pressure.** Start with the four counts and say them in the words of the example: "of the returns we flagged, how many were fraud?" The formula follows by itself.

> [!TRAP]
> **Splitting at random when examples are related.** Split by customer, document or time, so that nothing similar is on both sides. For anything that predicts the future, train on the past and test on later data.

> [!TRAP]
> **Tuning on the test set.** After twenty rounds of "small change, check the test score", you have fitted the test set. Use a validation set for the rounds.

> [!TRAP]
> **Calling an LLM for a problem with rows and columns.** Predicting late payment from 15 numeric columns is work for a tree model such as gradient boosting. It is cheaper, faster, repeatable and normally better.

## Interview questions

### Q1. What is the difference between supervised and unsupervised learning?

In supervised learning each training example has a correct answer, a label, and the model learns to predict it. Classifying support messages or estimating a delivery time are examples. In unsupervised learning there are no labels, and the model finds structure, such as groups of similar complaints.

The choice often depends on what data exists. If the client has history marked by staff, supervised learning works. If not, I may cluster the messages first to discover the categories, then label a few hundred. LLMs add a third path: they classify without any labels from us, and their checked results can become labels for a small model later.

### Q2. What is overfitting, and how do you notice it?

The model learned the training examples by heart, including random noise, so it does well on them and badly on new data. I notice it by comparing the training score with the validation score. 100% against 69% is a clear case.

I fix it with more or more varied data, a simpler model, regularisation (a penalty for large weights) or stopping earlier. The same thing happens with prompts: after many changes for the same ten examples, the prompt fits those ten. So I keep a set of cases that I don't read while I'm editing, and I report the result on that set.

### Q3. Explain precision and recall with an example.

A clinic wants to detect urgent messages. Precision: of the messages we marked urgent, how many really were? Recall: of the truly urgent messages, how many did we mark?

They pull against each other. If I mark everything as urgent, recall is 100% and precision is terrible. If I mark only the most obvious, precision is high and I miss people who need help. For the clinic, missing an urgent message is much worse, so I aim for very high recall and accept false alarms, as long as the nurses can still handle the number. I would agree on that limit with them.

### Q4. When is accuracy a good metric, and when not?

It is fine when classes are about equally common and all mistakes cost about the same, for example sorting messages into four balanced folders. It misleads when one class is rare, because always predicting the common class already scores high.

So I always compare with that simple baseline. If 95% of returns are honest, a score of 95% has no value. For rare events I use precision and recall for the rare class, and I show the confusion matrix, because it tells the team **which** mistakes happen. With several categories, I report the numbers per category, since a good average can hide one category that never works.

### Q5. What is data leakage? Give an example you would look for first.

It is when the model gets information in training or testing that it won't have in real use. The test then looks much better than production.

The first thing I look for is related rows on both sides of the split: several messages of the same customer, copies of a document, or sentences generated from one template. The second is features from the future, like a status that is set only after the event. For LLM work there is another form: the few-shot examples in the prompt also appear in the test set, or a public benchmark was part of the model's training data. If a result looks too good, I look for a leak before I celebrate.

### Q6. What is wrong with this code?

```python
vectorizer = TfidfVectorizer().fit(all_texts)
features = vectorizer.transform(all_texts)
X_train, X_test, y_train, y_test = train_test_split(features, labels)
for alpha in (0.01, 0.1, 1, 10):
    model = LogisticRegression(alpha=alpha).fit(X_train, y_train)
    print(alpha, model.score(X_test, y_test))
# the best value goes to production, with its score in the report
```

Two leaks. The vectoriser learned its vocabulary and word weights from all texts, including the test part. That effect is usually small, but easy to avoid. The larger one: the test set is used to choose `alpha`, and then its score is reported. The best of four tries is a little lucky, so the number is too optimistic.

I would split first, put vectoriser and model in one pipeline that is fitted on training data only, choose `alpha` with a validation set or cross-validation, and use the test set once at the end. I would also check whether related texts need to stay on one side of the split.

### Q7. How do you choose the threshold of a classifier?

From the cost of the two mistakes. I ask the business: what happens if we miss one, and what happens if we raise a false alarm? Then I calculate the total cost at different thresholds on validation data and take the cheapest, within limits such as "staff can check 40 cases per day".

Often I use two thresholds. Above the high one, the system acts by itself. Below the low one, it does nothing. Between them, a person decides. I also check the threshold again after some months, because the share of positive cases changes and so does the best point.

### Q8. Explain gradient descent to a product manager.

The model has many small dials. We show it an example, it answers, and we measure how wrong it was. Then we calculate, for each dial, whether turning it a little left or right would make the error smaller, and we turn all of them a tiny bit in the good direction. We repeat that many times with many examples.

The size of that bit matters: too small takes forever, too large keeps jumping past the good position. The useful consequence for a product manager is this: the model becomes good at exactly what we measured, on data like the examples. If the examples are old or one-sided, so is the model.

### Q9. (Senior) A client wants an LLM to classify two million messages per month into eight categories. What do you propose?

I start with an LLM to learn the problem, not as the final design. In the first week it classifies a sample, staff correct the results, and we find out whether the eight categories are clear. That also gives us labels.

Then I compare three options on the same unseen messages: a small LLM, a classic text model, and a combination where the classic model answers when it is confident and the LLM takes the rest. I report quality per category, the monthly cost and the delay. With two million messages, the combination often wins, since most messages are simple. But I include the maintenance: a second model needs retraining and monitoring. If the small LLM costs only a few hundred dollars per month, simplicity may be worth more.

### Q10. (Senior) The model was 92% correct at launch and is 81% correct six months later. Nobody changed it. Why?

The world changed and the model didn't. This is called **drift**. Either the inputs changed: a new product, a new market, customers writing in another language. Or the meaning changed: the company now handles "change address" in a different team, so the old labels are wrong.

I compare recent messages with the training data: category shares, language, length, unknown words. Then I read a sample of recent mistakes. The fix is new labelled data from the last weeks and retraining, with the old test set plus a fresh one. For the future I plan a monthly sample checked by staff, and an alert when the share of low-confidence answers grows. LLM features need the same check, because their inputs drift too.

### Q11. What do F1 and ROC AUC tell you, and when do you avoid them?

F1 is the harmonic mean of precision and recall at one threshold. It is useful for comparing versions when both mistakes matter about equally. ROC AUC looks at all thresholds: it is the chance that a random positive case gets a higher score than a random negative one.

I avoid F1 as a target when the costs are clearly different, because it treats both sides the same. I'm careful with ROC AUC for rare events, since it can look excellent while precision is still poor. In a report to a client I use neither and say "we find 8 of 10 frauds, and staff check 100 cases per week to do it".

### Q12. How do these ideas apply when you only write prompts for an LLM?

Almost one to one. My collection of real cases with expected answers is the labelled data. The cases I use while editing the prompt are the validation set, and a hidden part is the test set. Changing the prompt for the same few cases is overfitting. Examples in the prompt that also appear in the test are leakage.

For a routing or moderation prompt, I calculate precision and recall per category, as for any classifier. For search in a RAG system, recall tells me if the right document was found at all. So the difference isn't the method. It is only that I improve the system with text and context instead of adjusting weights.

## Problem solving

### Problem 1: Which filter should the clinic use?

A clinic gets 2,000 messages per week, 100 of them urgent. Two filters were tested:

- Filter A marks 150 messages, 90 of them urgent.
- Filter B marks 80 messages, 72 of them urgent.

Calculate precision, recall and F1. A missed urgent message costs the clinic about $200 in follow-up work, and a false alarm $5. Which filter do you recommend?

#### Solution

```python
def judge(name: str, marked: int, correct: int, urgent: int = 100):
    precision, recall = correct / marked, correct / urgent
    f1 = 2 * precision * recall / (precision + recall)
    cost = (urgent - correct) * 200 + (marked - correct) * 5
    print(f"{name}: precision {precision:.0%}, recall {recall:.0%}, "
          f"F1 {f1:.2f}, weekly cost ${cost}")

judge("A", marked=150, correct=90)
judge("B", marked=80, correct=72)
```

```text
A: precision 60%, recall 90%, F1 0.72, weekly cost $2300
B: precision 90%, recall 72%, F1 0.80, weekly cost $5640
```

F1 prefers B. The cost says A, clearly: it misses 10 urgent messages instead of 28, and 60 false alarms cost only a little time. This is the standard trap of a single score. It hides what the mistakes mean.

Ten missed messages per week is still too many for a clinic. Lower the threshold of A, show unmarked messages to staff too, and tell patients to call in an emergency. The filter should set the order of work, not decide who gets help.

### Problem 2: Design the split

You have 6,000 repair orders from three years and want to predict whether a repair will take longer than promised. One customer company has 900 of the orders. The data has these columns: device, fault, technician, promised days, order date, parts delay in days, final price. Describe the split, and say which columns you would remove.

#### Solution

**Split by time.** Train on the first 28 months, validate on the next 4, test on the last 4. In real use the model predicts future orders, so the test must be later than the training data. A random split would let the model learn from July to predict June.

**Watch the large customer.** With 15% of the rows, it can dominate. Report the result with and without it.

**Remove columns from the future.** The question is asked when the order arrives. At that moment nobody knows `parts delay in days` or `final price`. Both would give a wonderful test score and be empty in production. `technician` may also be unknown when the order arrives, so check. Keep device, fault, promised days, and the month from the order date.

**Baseline first.** If 30% of repairs are late, "never late" is 70% accurate. A model has to beat a simple rule such as "late if the average for this fault is longer than promised".

## Recap

- Machine learning finds rules from examples. Features go in, a label comes out, and training adjusts the weights.
- Training reduces a loss step by step: gradient descent.
- Keep three piles: learn on training, choose on validation, measure once on test.
- A large gap between training and validation scores means overfitting. Prompts can overfit too.
- Leakage makes results look too good. Split by customer, document or time when rows are related.
- Accuracy misleads for rare classes. Precision is about your alarms, recall about the real cases.
- The threshold is a business decision, based on the cost of each mistake.
- LLMs need no labels and understand new wording. Small classic models are almost free, fast and repeatable, and they win on tables.
- Start with an LLM, collect corrected results, and move to a small model if volume or speed demands it.
