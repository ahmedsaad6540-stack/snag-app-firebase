FROM node:22-slim

WORKDIR /app

# Copy package manifests and install production dependencies
COPY package*.json ./
RUN npm install --omit=dev

# Copy bot source code
COPY src ./src

# Directory for persistent WhatsApp session credentials (mount a volume here in production!)
RUN mkdir -p /app/auth_info

ENV NODE_ENV=production
ENV TZ=Africa/Cairo
ENV AUTH_DIR=/app/auth_info

CMD ["npm", "start"]
