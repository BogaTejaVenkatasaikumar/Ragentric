from sklearn.linear_model import LogisticRegression

# Training data
X = [[1], [2], [3], [5], [7], [9]]

# Labels
y = [0, 0, 0, 1, 1, 1]

# Create model
model = LogisticRegression()

# Train model
model.fit(X, y)

# Predict
prediction = model.predict([[6]])

# Probability
probability = model.predict_proba([[6]])

print("Prediction:", prediction)
print("Probability:", probability)