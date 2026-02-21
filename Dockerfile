FROM apify/actor-node:22

COPY package*.json ./
RUN npm --quiet set progress=false \
	&& npm install --omit=dev --omit=optional \
	&& (npm list --omit=dev --all || true) \
	&& rm -rf ~/.npm

COPY . ./

ENV APIFY_LOG_LEVEL=INFO

CMD npm start --silent
